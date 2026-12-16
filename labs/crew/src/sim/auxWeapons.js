// STEEL MEN: Crew - block C85: weapons of the torso and legs parts (the RTS parts' own weapons, before C85 the catalog
// left them unused). Two slots per mech next to the arm mounts: AUX_SLOT.TORSO (command `ability1`, key Q) and
// AUX_SLOT.LEGS (command `ability2`, key E). A part has either a weapon or (block C86) an active ability in its slot,
// never both: C86 plugs its abilities into the same slots / commands (mech.aux[k], def.aux[k] = null for an ability).
//
// Data: the workshop catalog derives a balance weapon per torso / legs part (data/loadout.json auxWeapons, catalog.js:
// `x_<Set>_<section>` with an `aux` record in Crew units), the balance patch lists them per mech as
// balance.mechs.<id>.auxWeapons = [torsoWeaponId | null, legsWeaponId | null]; the rules and the ammo per life come from
// balance.auxWeapons (prepareAuxWorld). Without that section nobody has slots (old balances / tests: unchanged).
//
// Behaviours (AUX_KIND, from the RTS weapon by data/loadout.json auxWeapons.behaviors):
//   SHOT    straight projectile with spread (flak shells, plasma orbs), splash
//   MISSILE missile with spread; `homing` ones home on the mech's locked target (lock.js - LOCKED), else fly straight
//   SHELL   ballistic shell (howitzer) on the crosshair point, horizontal distance clamped to [minRange, range]; the
//           flight time travels in AUX_FIRE.c (HUD / view)
//   RAY     hitscan beam (leg laser, laser guns) piercing `pierceCount` bodies within pierceLength after the first hit,
//           each further body x pierceFactor
//   AREA    EMP around the mech: damage to every enemy mech / monster in the radius + stun (no aim)
// A press fires a whole volley (burst shots auxWeapons.burstInterval apart, one ammo per volley); held = again as soon
// as it is ready. stopsToFire weapons fire only while the mech stands (leg / side speed <= standSpeed); legs weapons
// fire along the legs (horizontal) at the crosshair's height and only while the torso is within legArc of the legs.
// Stun (EMP): mech.stun s - no movement, no turning, no shot (mech.js, ClientPredictor); monsters: monster.stun s
// (monsters.js stepMonsters skips them).
// Deterministic (sim.rng via sim.spreadRoll), no allocation per tick. State hash: hashAux (only mechs with slots,
// stunned mechs / monsters - other matches hash as before).

import { EV, SURFACE } from './events.js';
import { castSegment } from './raycast.js';
import { torsoToWorld, aimPoint, createAim } from './aim.js';
import { clampMuzzle, groundAt } from './barriers.js';
import { LOCK } from './lock.js';
import { pilotOf } from './pilot.js';
// [C85 fix] avoidHit / reflectBeam: slot rays vs. evasion and deflectors with `beams` (C83)
import { attackFactor, damageKindOf, avoidHit, reflectBeam, AVOID, AVOID_SRC } from './abilities.js';
import { damageMechSplit } from './damage.js';
import { damageMonster } from './monsters.js';
import { monsterAimY, monsterGapY } from './monsterRef.js';
import { WEAPON_KIND, TEAM } from './world.js';
import { DEG_TO_RAD, lerp } from './math.js';
import { Rng, seedFrom } from './Rng.js';   // [C85 fix] bot slot sets (prepareAuxWorld only, never per tick)
import { capAuxRange } from './steelfrontWorld.js';   // [C123] Steelfront reduced ranges (preparation only)

/** Slot index of a part section (mech.aux[k], def.aux[k], command ABILITY_FLAGS[k]) */
export const AUX_SLOT = Object.freeze({ TORSO: 0, LEGS: 1 });
export const AUX_SLOTS = 2;
/** Command flag of each slot (src/sim/mech.js command, NET_QUANT.commandFlags) */
export const ABILITY_FLAGS = Object.freeze(['ability1', 'ability2']);
/** Behaviour of a slot weapon (prepared weapon .behavior; AUX_FIRE ev.d) */
export const AUX_KIND = Object.freeze({ SHOT: 0, MISSILE: 1, SHELL: 2, RAY: 3, AREA: 4 });
const KIND_OF_NAME = Object.freeze({ shot: AUX_KIND.SHOT, missile: AUX_KIND.MISSILE, shell: AUX_KIND.SHELL,
  ray: AUX_KIND.RAY, area: AUX_KIND.AREA });
/**
 * What a slot can do now (auxStatus; HUD on host and client): NONE = empty slot, READY, FIRING = a volley is on,
 * COOLDOWN, EMPTY = no ammo left (respawn / service refill), BUSY = wreck, stunned, service or building, BROKEN = the
 * legs are gone (legs slot), STOP = a stopsToFire weapon while moving, ARC = legs weapon with the torso out of legArc
 */
export const AUX_STATUS = Object.freeze({ NONE: 0, READY: 1, FIRING: 2, COOLDOWN: 3, EMPTY: 4, BUSY: 5, BROKEN: 6,
  STOP: 7, ARC: 8 });

const EPS = 1e-6;
const TIMER_SNAP = 1e-6;   // burst timer within this of 0 counts as run out (float sums of dt)
const BODY_ID_STRIDE = 1024;   // ray: body id = surface x this + index (as weapons.js)

// ---------------------------------------------------------------------------------------------------------------- setup

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const pos = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
const point = (p) => ({ x: num(p?.x, 0), y: num(p?.y, 0), z: num(p?.z, 0) });

/** The rules of balance.auxWeapons (null = no section: no slots in this world) */
function prepareRules(A) {
  if (!A || typeof A !== 'object') return null;
  return {
    burstInterval: pos(A.burstInterval, 0),
    standSpeed: num(A.standSpeed, 0),
    legArc: num(A.legArcDeg, 0) * DEG_TO_RAD,
    legArcCos: Math.cos(num(A.legArcDeg, 0) * DEG_TO_RAD),
    botConeCos: Math.cos(num(A.botConeDeg, 0) * DEG_TO_RAD),   // bots: torso slot fires with the target within this
    gravity: pos(A.gravity, 0),
    splashFactor: num(A.splashFactor, 0),
    splashEdge: num(A.splashEdgeFactor, 0),
    stunMax: pos(A.stunMaxSeconds, 0),
    missileTurnRate: num(A.missileTurnRateDeg, 0) * DEG_TO_RAD,
    shellLifeMargin: num(A.shellLifeMarginSec, 0),
    pierceStep: pos(A.pierceStep, EPS),
    muzzleTorso: point(A.muzzle?.torso),
    muzzleLegs: point(A.muzzle?.legs),
    ammoDefault: Math.max(0, Math.round(num(A.ammoDefault, 0))),
    weapons: A.weapons ?? {},
  };
}

/**
 * A slot weapon from a balance weapon entry with an `aux` record (catalog.js deriveAuxWeapon, Crew units). null when
 * the entry is no slot weapon.
 */
function prepareAuxWeapon(id, raw, slot, R, ranges = null) {
  const a = raw?.aux;
  if (!a || typeof a !== 'object') return null;
  const behavior = KIND_OF_NAME[a.behavior] ?? AUX_KIND.SHOT;
  const speed = pos(raw.projectileSpeed, 0);
  // [C123] Steelfront: the mode's reduced range per behaviour (world.steelfront.ranges; null elsewhere = unchanged). The
  // life below follows it: a shot ends (falls without damage) at the cap, a shell / ray never reaches past it
  const behaviorName = KIND_OF_NAME[a.behavior] !== undefined ? a.behavior : 'shot';
  const range = capAuxRange(pos(raw.range, 0), behaviorName, ranges);
  const ammo = R.weapons[a.rtsId]?.ammo;
  return {
    id,
    rtsId: a.rtsId ?? id,
    slot,
    behavior,
    type: raw.type,   // Crew weapon type (sounds, attackFactor: ranged)
    kind: behavior === AUX_KIND.MISSILE ? WEAPON_KIND.missile : behavior === AUX_KIND.RAY ? WEAPON_KIND.laser
      : WEAPON_KIND.projectile,   // projectile.kind (view tracer style)
    damage: num(raw.damage, 0),
    damageKind: damageKindOf(raw.damageKind),
    burst: Math.max(1, Math.round(num(a.burst, 1))),
    cooldown: num(a.cooldown, 0),
    range,
    // [C123] Steelfront: the behaviour's range cap (Infinity = none / other modes); only capped ones set the tower range
    sfCap: ranges && ranges.aux?.[behaviorName] > 0 ? ranges.aux[behaviorName] : Infinity,
    minRange: Math.min(num(a.minRange, 0), range),
    speed,
    life: speed > 0 ? range / speed : 0,
    splash: num(a.splash, 0),
    spread: num(raw.spreadDeg, 0) * DEG_TO_RAD,
    stopsToFire: a.stopsToFire === true,
    homing: a.homing === true,
    pierceCount: Math.max(0, Math.round(num(a.pierce?.count, 0))),
    pierceFactor: num(a.pierce?.damageFactor, 1),
    pierceLength: num(a.pierce?.length, 0),
    stun: num(a.stun, 0),
    ammo: Math.max(0, Math.round(num(ammo, R.ammoDefault))),
  };
}

/**
 * Once per ArenaSim, right after buildWorld (before the mechs are made): world.aux = the rules, every mech definition
 * of the world (world.mechs, the spawns' own loadout definitions) gets def.aux = [torso weapon | null, legs weapon | null]
 * from balance.mechs.<def.id>.auxWeapons. A definition made elsewhere keeps def.aux undefined (= no slots).
 *
 * [C85 fix, review defect 3] Bots of the stock mechs (balance.auxWeapons.bots.mechs - duel / FFA enemies, Defense allies,
 * deathmatch bots; never the workshop-built crew_enemy_* loadouts, never mech 0 = the player / host) get a slot set
 * (bots.sets: [torso weapon id | null, legs weapon id | null], balance.weapons entries with an `aux` record) with the
 * chance bots.share: the spawn's definition is replaced by a copy with that def.aux. The rolls come from an own
 * generator (seed ^ bots.salt, spawn order), never sim.rng: host, clients (same seed) and replays build the same
 * mechs, and the main random sequence stays as it was. No bots section (old balances / tests) = nothing changes.
 */
export function prepareAuxWorld(world, balance, seed = 0, bots = true) {
  const R = prepareRules(balance.auxWeapons);
  world.aux = R;
  const cache = new Map();
  const weaponOf = (id, slot) => {
    if (!R || typeof id !== 'string') return null;
    const key = `${slot}:${id}`;
    if (!cache.has(key)) cache.set(key, prepareAuxWeapon(id, balance.weapons?.[id], slot, R, world.steelfront?.ranges ?? null));
    return cache.get(key);
  };
  const auxOf = (list) => {
    const ok = Array.isArray(list);
    return [ok ? weaponOf(list[AUX_SLOT.TORSO], AUX_SLOT.TORSO) : null, ok ? weaponOf(list[AUX_SLOT.LEGS], AUX_SLOT.LEGS) : null];
  };
  const prepare = (def) => {
    if (!def || def.aux !== undefined) return;
    def.aux = auxOf(balance.mechs?.[def.id]?.auxWeapons);
  };
  for (const def of Object.values(world.mechs)) prepare(def);
  const spawns = world.arena.mechSpawns;
  for (const s of spawns) prepare(s.def);
  // bot slot sets
  const B = bots ? balance.auxWeapons?.bots : null;
  const share = num(B?.share, 0);
  if (!R || !(share > 0) || !Array.isArray(B.sets) || B.sets.length === 0 || !Array.isArray(B.mechs)) return;
  const sets = B.sets.map(auxOf);
  const rng = new Rng((seedFrom(seed) ^ (num(B.salt, 0) >>> 0)) >>> 0);
  const variants = new Map();   // def -> [variant per set] (bots with the same mech and set share one definition)
  for (let i = 1; i < spawns.length; i++) {
    const s = spawns[i];
    if (!s.ai || !B.mechs.includes(s.def.id) || hasAux(s.def)) continue;
    if (!rng.chance(share)) continue;
    const k = rng.int(sets.length);
    if (!hasAux({ aux: sets[k] })) continue;   // a set of unknown weapon ids: the bot stays as it is
    if (!variants.has(s.def)) variants.set(s.def, []);
    const list = variants.get(s.def);
    if (!list[k]) list[k] = { ...s.def, aux: sets[k], auxBotSet: sets[k] };   // [C86 fix] the set: TDM choices (below)
    s.def = list[k];
  }
}

/**
 * [C86 fix, review-c86 point 3] Team deathmatch (reinforce.js createReinforce, once per match): a bot whose spawn
 * definition `from` got a slot set (prepareAuxWorld) keeps it on its other loadout choices - `def` becomes a copy with the
 * same def.aux (like a variant above; def.act dropped, so it is built again with the weapons - a weapon wins its slot).
 * A choice with its own slot weapons, a bot without a set (auxBotSet absent: no auxBots, older replays) = `def`
 * unchanged. Allocates (construction). Runs before botActiveChoice (a bot has a slot set or an ability set, never both).
 */
export function botAuxChoice(from, def) {
  const set = from?.auxBotSet;
  if (!set || !def || def === from || hasAux(def)) return def;
  return { ...def, aux: set, auxBotSet: set, act: undefined };
}

/** Slot states of a new mech (mech.aux; mech.js createMech) */
export function createAuxSlots() {
  const out = [];
  for (let k = 0; k < AUX_SLOTS; k++) {
    // weapon = the definition's slot weapon these values belong to (a changed definition - team deathmatch loadout -
    // refills the slot), ammo = volleys left this life, cooldown s, burstLeft / burstTimer = shots of the running volley
    // and s to the next one, trigger = the command flag this tick, firedTick = the last shot's tick (view / HUD)
    out.push({ weapon: null, ammo: 0, cooldown: 0, burstLeft: 0, burstTimer: 0, trigger: false, firedTick: -1 });
  }
  return out;
}

/** The slots as after a respawn: the definition's weapons, full ammo, nothing running; no stun (mech.js resetMech) */
export function resetAux(m) {
  m.stun = 0;
  const st = m.aux;
  if (!st) return;
  for (let k = 0; k < st.length; k++) {
    const s = st[k];
    s.weapon = m.def.aux ? m.def.aux[k] ?? null : null;
    s.ammo = s.weapon ? s.weapon.ammo : 0;
    s.cooldown = 0; s.burstLeft = 0; s.burstTimer = 0; s.trigger = false; s.firedTick = -1;
  }
}

/** The mech's definition has a weapon in some slot */
export const hasAux = (def) => !!def.aux && (def.aux[0] !== null || def.aux[1] !== null);

/** Slot weapon k of a mech (null = empty / an ability) */
export const auxWeaponOf = (m, k) => (m.def.aux ? m.def.aux[k] ?? null : null);

/** [C60 service] Some slot has less ammo than a full life (service.js needsRepair) */
export function auxNeedsAmmo(m) {
  const st = m.aux;
  if (!st || !m.def.aux) return false;
  for (let k = 0; k < st.length; k++) {
    const w = m.def.aux[k];
    if (w && st[k].weapon === w && st[k].ammo < w.ammo) return true;
  }
  return false;
}

/** [C60 service] Refills every slot's ammo (service.js stepServiceMech: at once, like a full magazine) */
export function refillAux(m) {
  const st = m.aux;
  if (!st || !m.def.aux) return;
  for (let k = 0; k < st.length; k++) {
    const w = m.def.aux[k];
    if (w && st[k].weapon === w) st[k].ammo = w.ammo;
  }
}

// ---------------------------------------------------------------------------------------------------------------- status

function legsPresent(m) {
  const legs = m.def.legParts;
  if (!legs || legs.length === 0) return true;
  for (let i = 0; i < legs.length; i++) if (m.partHp[legs[i]] > 0) return true;
  return false;
}

/** Stands still enough for a stopsToFire weapon (leg and side speed within standSpeed) */
const standing = (m, R) => Math.abs(m.speed) <= R.standSpeed && Math.abs(m.strafeSpeed) <= R.standSpeed;

/**
 * AUX_STATUS of slot k of mech m (pure; host and client: the client mirror carries ammo / cooldown / burst from the
 * snapshot). rules = world.aux (null = NONE).
 */
export function auxStatus(rules, m, k) {
  const w = auxWeaponOf(m, k);
  const s = m.aux ? m.aux[k] : null;
  if (!rules || !w || !s) return AUX_STATUS.NONE;
  if (!m.alive) return AUX_STATUS.BUSY;
  if (s.burstLeft > 0) return AUX_STATUS.FIRING;
  if (s.ammo <= 0) return AUX_STATUS.EMPTY;
  if (s.cooldown > 0) return AUX_STATUS.COOLDOWN;
  if (m.stun > 0 || m.servicing || m.work > 0 || m.holdFire === true) return AUX_STATUS.BUSY;   // [C98 parley] holdFire
  if (k === AUX_SLOT.LEGS && !legsPresent(m)) return AUX_STATUS.BROKEN;
  if (w.stopsToFire && !standing(m, rules)) return AUX_STATUS.STOP;
  if (k === AUX_SLOT.LEGS && Math.abs(m.twist) > rules.legArc) return AUX_STATUS.ARC;
  return AUX_STATUS.READY;
}

// ---------------------------------------------------------------------------------------------------------------- per tick

// scratch (module constants, reused)
const aim = createAim();
const muzzle = { x: 0, y: 0, z: 0 };
const off = { x: 0, y: 0, z: 0 };

/**
 * The slots of one mech for one tick (ArenaSim.step after the arms; dead mechs only drop a running volley). cmd =
 * this tick's command (ability1 / ability2).
 */
export function stepAux(sim, m, cmd, dt) {
  const R = sim.world.aux;
  const st = m.aux;
  if (!R || !st) return;
  for (let k = 0; k < st.length; k++) {
    const shots = stepAuxSlot(R, m, k, cmd[ABILITY_FLAGS[k]] === true, dt);
    if (shots === 0) continue;
    const w = st[k].weapon;
    for (let i = 0; i < shots; i++) fireOne(sim, m, k, w, R);
    st[k].firedTick = sim.tick;
  }
}

/**
 * [C85 fix, review defect 4] The timers of slot k for one tick, without the shots themselves: weapon sync (a changed
 * definition refills the slot), cooldown, volley start (READY + trigger: one ammo, cooldown, burst), volley run / break.
 * Returns how many shots leave this tick (the caller fires them: stepAux on the host, ClientPredictor queues predicted
 * AUX_FIRE events). Pure state of the mech (same numbers on host and client), no rng, no allocation.
 */
export function stepAuxSlot(R, m, k, trigger, dt) {
  const s = m.aux[k];
  const defs = m.def.aux;
  const w = defs ? defs[k] ?? null : null;
  if (s.weapon !== w) {   // another definition (team deathmatch loadout): its slot as after a respawn
    s.weapon = w; s.ammo = w ? w.ammo : 0; s.cooldown = 0; s.burstLeft = 0; s.burstTimer = 0; s.firedTick = -1;
  }
  s.trigger = false;
  if (!w) return 0;
  if (s.cooldown > 0) { s.cooldown -= dt; if (s.cooldown <= TIMER_SNAP) s.cooldown = 0; }
  if (!m.alive) { s.burstLeft = 0; s.burstTimer = 0; return 0; }
  s.trigger = trigger;
  if (s.burstLeft > 0) {
    // a running volley stops when the mech is stunned / busy or its legs are gone
    if (m.stun > 0 || m.servicing || m.work > 0 || m.holdFire === true || (k === AUX_SLOT.LEGS && !legsPresent(m))) {   // [C98 parley] holdFire
      s.burstLeft = 0; s.burstTimer = 0;
      return 0;
    }
    s.burstTimer -= dt;
  } else {
    if (!trigger || auxStatus(R, m, k) !== AUX_STATUS.READY) return 0;
    s.ammo--;
    s.cooldown = w.cooldown / m.fireRateFactor;   // weapons energy / pilot fire rate: faster like the arms
    s.burstLeft = w.burst;
    s.burstTimer = 0;
  }
  let shots = 0;
  while (s.burstLeft > 0 && s.burstTimer <= TIMER_SNAP) {   // burstInterval 0 (data): the whole volley in this tick
    shots++;
    s.burstLeft--;
    s.burstTimer += R.burstInterval;
  }
  if (s.burstLeft === 0) s.burstTimer = 0;
  return shots;
}

/**
 * World muzzle of slot k into `out` (torso: above the shoulder from the eye; legs: in front of the knees). world =
 * sim.world (world.aux = the rules); eye = the cockpit eye (aim.js). Also the client's predicted AUX_FIRE (ClientPredictor).
 */
export function auxMuzzle(world, m, k, eye, out) {
  const arena = world.arena;
  const R = world.aux;
  if (k === AUX_SLOT.TORSO) {
    const o = R.muzzleTorso;
    torsoToWorld(o.x, o.y, o.z, m.legYaw + m.twist, m.pitch, off);
    out.x = eye.x + off.x; out.y = eye.y + off.y; out.z = eye.z + off.z;
    clampMuzzle(arena, eye.x, eye.y, eye.z, out);
  } else {
    const o = R.muzzleLegs;
    torsoToWorld(o.x, 0, o.z, m.legYaw, 0, off);
    const gy = groundAt(arena, m.x, m.z) + m.alt;   // [C86 review] + height over the ground (a jetpack torso, a roof)
    out.x = m.x + off.x; out.y = gy + o.y; out.z = m.z + off.z;
    clampMuzzle(arena, m.x, out.y, m.z, out);
  }
}

/** Damage of one hit of slot weapon w for mech m (pilot damage skill, damageBonus of its parts) */
function hitDamage(m, w) {
  let d = w.damage * pilotOf(m).damage;
  const bonus = attackFactor(m, w);
  if (bonus !== 1) d *= bonus;
  return d;
}

function fireOne(sim, m, k, w, R) {
  m.stats.shots++;
  if (w.behavior === AUX_KIND.AREA) { empBlast(sim, m, w, R); return; }
  aimPoint(sim, m, aim);
  auxMuzzle(sim.world, m, k, aim.eye, muzzle);
  const mx = muzzle.x, my = muzzle.y, mz = muzzle.z;
  // target point: torso = the crosshair point; legs = along the legs (horizontal) at the crosshair point's distance
  // and height
  let tx = aim.x, ty = aim.y, tz = aim.z;
  if (k === AUX_SLOT.LEGS) {
    const hx = aim.x - mx, hz = aim.z - mz;
    const hd = Math.sqrt(hx * hx + hz * hz);
    tx = mx - Math.sin(m.legYaw) * hd; tz = mz - Math.cos(m.legYaw) * hd;
  }
  let dx = tx - mx, dy = ty - my, dz = tz - mz;
  // AUX_FIRE: c = SHELL flight time s / RAY end height (else 0), (u, v) = SHELL aimed landing point / RAY end (else 0)
  let evC = 0, ex = 0, ez = 0;
  let flight = 0;
  if (w.behavior === AUX_KIND.SHELL) {
    // ballistic: horizontal distance clamped to [minRange, range]; a clamped point lands on the ground there
    const hd0 = Math.sqrt(dx * dx + dz * dz);
    const ux = hd0 > EPS ? dx / hd0 : -Math.sin(m.legYaw + m.twist), uz = hd0 > EPS ? dz / hd0 : -Math.cos(m.legYaw + m.twist);
    let hd = hd0;
    if (hd < w.minRange || hd > w.range) {
      hd = hd < w.minRange ? w.minRange : w.range;
      tx = mx + ux * hd; tz = mz + uz * hd; ty = groundAt(sim.world.arena, tx, tz);
    }
    const vh = w.speed > EPS ? w.speed : 1;
    flight = Math.max(hd / vh, sim.dt);
    const g = R.gravity;
    // + g dt / 2: the pool takes gravity off before it moves (semi-implicit step), so the shell lands on the point
    const vy = (ty - my) / flight + 0.5 * g * flight + 0.5 * g * sim.dt;
    let yaw = Math.atan2(-ux, -uz);
    if (w.spread > 0) yaw += sim.spreadRoll() * w.spread;
    const p = spawnShot(sim, m, w, mx, my, mz, -Math.sin(yaw) * vh, vy, -Math.cos(yaw) * vh, flight + R.shellLifeMargin);
    if (p) p.gravity = g;
    evC = flight;
    ex = tx; ez = tz;   // [C85 fix] the aimed landing point (view / HUD impact marker; spread may move the real one)
  } else if (w.behavior === AUX_KIND.RAY) {
    // [C85 fix, review defect 7] the weapon's spread (data spreadDeg, like every other shot; the arm laser has 0)
    let yaw = Math.atan2(-dx, -dz);
    let pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
    if (w.spread > 0) { yaw += sim.spreadRoll() * w.spread; pitch += sim.spreadRoll() * w.spread; }
    const cp = Math.cos(pitch);
    fireRay(sim, m, w, R, mx, my, mz, -Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
    ex = rayEnd.x; ez = rayEnd.z;
    evC = rayEnd.y;   // [C85 fix] the ray end's height (view: sparks at the real end, not at the muzzle height)
  } else {
    let yaw = Math.atan2(-dx, -dz);
    let pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
    if (w.spread > 0) { yaw += sim.spreadRoll() * w.spread; pitch += sim.spreadRoll() * w.spread; }
    const cp = Math.cos(pitch), v = w.speed;
    const p = spawnShot(sim, m, w, mx, my, mz, -Math.sin(yaw) * cp * v, Math.sin(pitch) * v, -Math.cos(yaw) * cp * v, w.life);
    if (p && w.behavior === AUX_KIND.MISSILE && w.homing && m.lockState === LOCK.LOCKED && m.lockTarget >= 0) {
      p.target = m.lockTarget;   // homes on the locked mech / monster (MONSTER_LOCK + id), constant speed
      p.turnRate = R.missileTurnRate;
      p.maxSpeed = v;
    }
  }
  const e = sim.events.push(EV.AUX_FIRE, k, m.index, evC, mx, my, mz);
  if (e) { e.d = w.behavior; e.u = ex; e.v = ez; }
}

function spawnShot(sim, m, w, x, y, z, vx, vy, vz, life) {
  const p = sim.projectiles.spawn(x, y, z, vx, vy, vz, life, m.team, m.index, hitDamage(m, w), w.kind);
  if (p) { p.dmgKind = w.damageKind; p.splash = w.splash; p.fx = w; p.fxId = p.id; }   // [C88] fx: visual only
  return p;
}

const rayEnd = { x: 0, y: 0, z: 0 };

/** Hitscan ray with pierce (RAY): bodies along it up to range, pierceCount more within pierceLength of the first */
function fireRay(sim, m, w, R, sx, sy, sz, dx, dy, dz) {
  const hit = sim.scratchHit;
  let x = sx, y = sy, z = sz;
  let left = w.range;
  let damage = hitDamage(m, w);
  let hits = 0, last = -1;
  const maxHits = 1 + w.pierceCount;
  const maxCasts = maxHits * 2 + 1;   // a re-hit of the same body only moves the start on (bounded)
  rayEnd.x = x + dx * left; rayEnd.y = y + dy * left; rayEnd.z = z + dz * left;
  for (let c = 0; c < maxCasts && hits < maxHits && left > EPS; c++) {
    const ex = x + dx * left, ey = y + dy * left, ez = z + dz * left;
    rayEnd.x = ex; rayEnd.y = ey; rayEnd.z = ez;
    if (!castSegment(sim, x, y, z, ex, ey, ez, m.team, hit)) break;
    const travelled = hit.t * left;
    rayEnd.x = hit.x; rayEnd.y = hit.y; rayEnd.z = hit.z;
    const body = hit.surface === SURFACE.MECH || hit.surface === SURFACE.MONSTER || hit.surface === SURFACE.TARGET;
    const id = hit.surface * BODY_ID_STRIDE + hit.index;
    if (!body || id !== last) {
      // [C85 fix, review defect 7] a mech under the ray rolls evasion and a deflector with `beams` like an arm laser
      // beam (AVOID_SRC.BEAM, C83); a deflected ray goes back into the shooter and ends here, an evaded one ends at the
      // mech. The hit itself carries no EV_FLAG.BEAM (one shot, not a beam tick: sparks / sounds / HUD as a hit).
      if (hit.surface === SURFACE.MECH) {
        const target = sim.mechs[hit.index];
        const av = avoidHit(sim, target, m.index, AVOID_SRC.BEAM, null, hit.x, hit.y, hit.z, m.x, m.z);
        if (av === AVOID.DEFLECTED) reflectBeam(sim, target, m.index, damage, w.damageKind, WEAPON_KIND.laser, hit.x, hit.y, hit.z);
        if (av !== AVOID.HIT) break;
      }
      sim.applyHit(m.index, damage, m.x, m.z, hit, hits === 0, true, false, w.damageKind, true);
      if (!body) break;   // the static world stops the ray
      hits++;
      last = id;
      damage *= w.pierceFactor;
      left -= travelled;
      if (hits === 1) left = Math.min(left, w.pierceLength);   // pierce reaches pierceLength past the first body
    } else {
      left -= travelled;
    }
    // go on just past the hit point (the next cast must not start inside the face it hit)
    x = hit.x + dx * R.pierceStep; y = hit.y + dy * R.pierceStep; z = hit.z + dz * R.pierceStep;
    left -= R.pierceStep;
  }
}

/** True when a mech / monster team counts as an enemy of `team` (free for all: team = index) */
const hostile = (team, other) => team !== other;

/** EMP (AREA): every enemy mech and monster within the radius takes the damage and the stun (no falloff, RTS area) */
function empBlast(sim, m, w, R) {
  const r = w.splash;
  const damage = hitDamage(m, w);
  const gy = groundAt(sim.world.arena, m.x, m.z) + m.alt;   // [C86 review] the blast at the mech in the air / on a roof
  const ev = sim.events.push(EV.EMP_BLAST, m.index, 0, r, m.x, gy + m.def.aimY, m.z);
  if (ev) ev.d = m.index;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (o === m || !o.alive || !hostile(m.team, o.team) || o.arriving > 0) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const dy = m.alt - o.alt;   // [C86 review] 3D: height difference of the two (jumps, roofs); both 0 = the old 2D test
    if (dx * dx + dz * dz + dy * dy > r * r) continue;
    damageMechSplit(sim, o, damage, m.index, m.x, m.z, w.damageKind);
    stunMech(sim, o, w.stun, m.index, R);
  }
  const pool = sim.monsters;
  if (pool && hostile(m.team, pool.team)) {
    const list = pool.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      const dx = o.x - m.x, dz = o.z - m.z;
      const dy = monsterGapY(o, m.alt ?? 0);   // [C107 review] a monster high in a leap / under the sea: 3D (0 = old 2D)
      const rr = r + o.radius;
      if (dx * dx + dz * dz + dy * dy > rr * rr) continue;
      damageMonster(sim, i, damage, m.index, o.x, monsterAimY(sim, o), o.z);
      if (o.alive) stunMonster(sim, o, w.stun, m.index, R);
    }
  }
}

/** Stuns a living, unprotected mech for `seconds` (the longer of the running and the new one, at most stunMax) */
export function stunMech(sim, o, seconds, source, R = sim.world.aux) {
  if (!R || !(seconds > 0) || !o.alive || o.protect > 0 || sim.winnerTeam >= 0) return;
  const t = Math.min(R.stunMax, Math.max(o.stun, seconds));
  if (!(t > o.stun)) return;
  o.stun = t;
  o.speed = 0; o.strafeSpeed = 0; o.sprinting = false;   // it stops at once (no sliding)
  const e = sim.events.push(EV.STUNNED, o.index, SURFACE.MECH, t, o.x, 0, o.z);
  if (e) e.d = source;
}

/** Stuns a living monster (monsters.js skips it while monster.stun > 0) */
export function stunMonster(sim, o, seconds, source, R = sim.world.aux) {
  if (!R || !(seconds > 0) || !o.alive || sim.winnerTeam >= 0) return;
  const t = Math.min(R.stunMax, Math.max(o.stun ?? 0, seconds));
  if (!(t > (o.stun ?? 0))) return;
  o.stun = t;
  const e = sim.events.push(EV.STUNNED, o.slot, SURFACE.MONSTER, t, o.x, 0, o.z);
  if (e) { e.d = source; e.u = o.id; }
}

/**
 * [C86 review] Vertical gap (m) of splash: how far mech o's feet stand above a hit at height y (measured from the ground
 * under the mech, a hit below that ground counts as on it). 0 for a mech on the ground (alt 0), so the splash of matches
 * without jumps / roofs stays the old 2D distance (dx² + dz² + 0 is the same float).
 */
function airGap(sim, o, y) {
  if (!(o.alt > 0)) return 0;
  const up = y - groundAt(sim.world.arena, o.x, o.z);
  return Math.max(0, o.alt - (up > 0 ? up : 0));
}

/**
 * Splash of a slot projectile (projectile.splash > 0) at its hit (ArenaSim.onProjectileHit, after the direct hit): the
 * other enemy mechs / monsters within the radius take damage x splashFactor x lerp(1, splashEdge, distance / radius)
 * (RTS splashDamageFactor / splashEdgeFactor). The body hit directly is left out (it took the full hit).
 */
export function auxSplash(sim, p, hit) {
  const R = sim.world.aux;
  const r = p.splash;
  if (!R || !(r > 0) || !(R.splashFactor > 0)) return;
  const base = p.damage * R.splashFactor;
  const direct = hit.surface === SURFACE.MECH ? hit.index : -1;
  const directMonster = hit.surface === SURFACE.MONSTER ? hit.index : -1;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (i === direct || !o.alive || !hostile(p.team, o.team) || o.arriving > 0) continue;
    const dx = o.x - hit.x, dz = o.z - hit.z;
    const dy = airGap(sim, o, hit.y);   // [C86 review] 3D: a mech in the air / on a roof above the hit (0 on the ground)
    const d = Math.sqrt(dx * dx + dz * dz + dy * dy);
    if (d > r) continue;
    damageMechSplit(sim, o, base * lerp(1, R.splashEdge, d / r), p.owner, p.sx, p.sz, p.dmgKind);
  }
  const pool = sim.monsters;
  if (pool && p.team !== TEAM.MONSTERS) {
    const list = pool.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (i === directMonster || !o.alive) continue;
      const dx = o.x - hit.x, dz = o.z - hit.z;
      const d0 = Math.max(0, Math.sqrt(dx * dx + dz * dz) - o.radius);
      const dy = monsterGapY(o, hit.y);   // [C107 review] a monster high in a leap / under the sea: 3D (0 = old 2D)
      const d = dy > 0 ? Math.sqrt(d0 * d0 + dy * dy) : d0;
      if (d > r) continue;
      damageMonster(sim, i, base * lerp(1, R.splashEdge, d / r), p.owner, o.x, monsterAimY(sim, o), o.z);
    }
  }
}

/**
 * Bots (MechBrain / DefenseBrain, after their arm triggers): the slot flags of this tick's command. t = the brain's
 * target in sight (a mech or a monster: x, z, optional radius) or null. A slot fires when it is ready, the target lies
 * in its range (EMP: in the radius) and in front (torso: within auxWeapons.botConeDeg of the torso; legs: within legArc
 * of the legs). A stopsToFire weapon first stops the mech (throttle / side step / sprint 0 for this tick) and fires once
 * it stands. Pure reads of the state + the command: deterministic, no allocation.
 */
export function auxBotCommand(sim, m, cmd, t) {
  cmd.ability1 = false; cmd.ability2 = false;
  const R = sim.world.aux;
  const defs = m.def.aux;
  if (!R || !defs || !t || !m.alive || !m.aux) return;
  const dx = t.x - m.x, dz = t.z - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  for (let k = 0; k < AUX_SLOTS; k++) {
    const w = defs[k];
    const s = m.aux[k];
    if (!w || s.burstLeft > 0 || s.ammo <= 0 || s.cooldown > 0) continue;
    if (w.behavior === AUX_KIND.AREA) {
      if (d > w.splash + (t.radius ?? 0)) continue;
    } else {
      if (d > w.range || d < w.minRange) continue;
      const yaw = k === AUX_SLOT.LEGS ? m.legYaw : m.legYaw + m.twist;
      const front = d > EPS ? (-Math.sin(yaw) * dx - Math.cos(yaw) * dz) / d : 1;
      if (front < (k === AUX_SLOT.LEGS ? R.legArcCos : R.botConeCos)) continue;
    }
    const st = auxStatus(R, m, k);
    if (st === AUX_STATUS.STOP) { cmd.throttle = 0; cmd.strafe = 0; cmd.sprint = false; continue; }
    if (st !== AUX_STATUS.READY) continue;
    cmd[ABILITY_FLAGS[k]] = true;
    if (w.stopsToFire) { cmd.throttle = 0; cmd.strafe = 0; cmd.sprint = false; }   // stands through the volley
  }
}

/**
 * State hash part (ArenaSim.stateHash): slots of mechs with slot weapons, stunned mechs and monsters only - a match
 * without them hashes as before C85
 */
export function hashAux(sim, add) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (m.stun > 0) { add(i); add(m.stun); }
    if (!m.aux || !hasAux(m.def)) continue;
    for (let k = 0; k < m.aux.length; k++) {
      const s = m.aux[k];
      add(s.ammo); add(s.cooldown); add(s.burstLeft); add(s.burstTimer); add(s.trigger ? 1 : 0);
    }
  }
  const pool = sim.monsters;
  if (pool) {
    const list = pool.list;
    for (let i = 0; i < list.length; i++) if (list[i].stun > 0) { add(i); add(list[i].stun); }
  }
}
