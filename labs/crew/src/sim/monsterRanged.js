// STEEL MEN: Crew - [C113] Monster Hunter ranged signatures (docs/blocks/C113.md, docs/notes/c113-hunter-ranged-signatures.md,
// docs/monster-hunter/GUIDE.md "Podpisy"): every type's own ranged attack in place of its plain projectile. Prepared in
// defenseWorld.js (type.rsig, hung on the attack it replaces: attack.rsig, run as rsig.atk); monsters.js calls
// rangedStrike at the end of that attack's wind-up (huntStrike), stepBeam while a beam fires (state ATTACK), stepRangedFx
// once per tick and rangedProjectileHit for the projectiles that carry an effect. OFF (every rangedSignature.enabled false
// and no dev switch) none of this runs: def.sigOn stays false, monsters.js runs the attack as the plain projectile, the
// pool below stays empty, the mech statuses stay 0 / 1 and nothing of it enters the state hash.
//
//   slime      a projectile; a hit (not blocked by a shield) slows the mech's legs (slowShare x speed, slowSeconds), and a
//              slime pool stays where it splashed (the mech's feet / the ground): mechs inside are slowed (puddleSlowShare,
//              puddleLinger s after they leave it)
//   spineFan   count projectiles in a fan of fanDeg at the mech
//   roar       a cone in front (range x size, arcDeg): every mech in it is thrown knockback m away (a raised shield in
//              front: x shieldKnockShare) and its aim sways (swayStrength fading over swaySeconds: aim.js)
//   discharge  a projectile no shield stops (cover false): the hit locks the mech's shield lockSeconds (cannot raise it, a
//              raised one drops at once: mech.js canRaiseShield / stepShieldRaise)
//   lob        a crystal on a high arc (over cover: no line of sight needed, no collision) to where the mech will be (lead s
//              ahead): a warn circle (radius x size) for flightSeconds, then damage x (1 - falloff x distance share) and a
//              throw outwards
//   swarm      count flyers with flyerHp each home on the mech (turnDeg / s, flyerSpeed, flyerLife s); a flyer hitting a
//              body bites it (a shield may block), any other surface ends it; shots of the mechs' projectiles that pass
//              within flyerRadius bring them down (projectiles.js -> shootFlyers; lasers / melee do not reach them)
//   ink        a projectile; a hit not blocked inks the cockpit glass (inkStrength fading over inkSeconds; bots aim worse)
//   beam       the wind-up is the long charge (the line along its facing shows), then beamSeconds of damage per s along a
//              line of range m, width x size, from its head along its facing (fixed: step out of it); obstacles cut it;
//              a raised shield in front takes it (shieldDrain empties it fast)
//   flash      mechs within range whose view points at the lure within coneDeg (full at 0) with a line of sight are
//              blinded blindSeconds x that share (a raised shield in front x shieldShare; glances under lowFlashSeconds
//              ignored)
//   lava       a lava ball as the lob, then a burning pool (puddleRadius x size, puddleSeconds): burnDps every burnPeriod
//              s to the mechs inside (no shield helps)
//   geyser     a warn circle at where the mech will be (lead s) for warnSeconds, then a column: damage, a throw outwards;
//              the column stands columnSeconds (look only)
// Damage x the monster's dmgMul x atkNorm (tier, wave, difficulty) as its other attacks; every length x m.scale except the
// projectiles' and the flash's ranges (as every ranged attack: the type's abilities). Deterministic: no rng besides
// damageMechByMonster's own (part pick / evasion, only when a hit happens), fixed pools, no allocation per tick.
// Import rule (C112 round 3): this module calls nothing at load time (the pool's hit object is made in createRangedFx).

import { EV, EV_FLAG, SURFACE } from './events.js';
import { TEAM, WEAPON_KIND } from './world.js';
import { castSegment, createHit } from './raycast.js';
import { damageMechByMonster, MONSTER_HIT, raisedShieldCover } from './damage.js';
import { knockMech, feetOf } from './activeAbilities.js';
import { eyePosition } from './aim.js';
import { angleDiff, yawOf } from './math.js';   // [C113 round 2] the flash cone in yaw
import { RSIG, RZONE, RFX, RSTATUS, STATUS_STEPS, WHIFF, stepMechStatus, clearMechStatus, zoneFlies } from './monsterSig.js';

const EPS = 1e-6;
const SNAP = 1e-6;            // s: a zone / flyer timer within this of 0 is over

const _dir = { x: 0, y: 0, z: 0 };   // scratch
const _eye = { x: 0, y: 0, z: 0 };
const _pt = { x: 0, z: 0 };

/**
 * [C113] The pool of a Monster Hunter simulation (monsters.js createMonsterPool: sim.monsters.fx), null without ranged
 * signature data (Defense, old data). zones / flyers = fixed lists (active flag; never swapped: the slot index travels);
 * hitFlyer = shootFlyers (projectiles.js calls it through the pool: no import of this module there)
 */
export function createRangedFx(world, rules) {
  const def = world.defense;
  if (!def?.hunter || !def.types.some((t) => !!t.rsig)) return null;
  const R = rules.defense.hunter.ranged;
  const zones = [];
  for (let i = 0; i < R.zones; i++) {
    zones.push({ active: false, id: 0, kind: RZONE.NONE, x: 0, z: 0, r: 0, t: 0, dur: 0, sx: 0, sz: 0, slot: -1, mid: 0,
      type: 0, dmg: 0, mul: 1, scale: 1, tick: 0 });
  }
  const flyers = [];
  for (let i = 0; i < R.flyers; i++) {
    flyers.push({ active: false, id: 0, x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, hp: 0, maxHp: 0, life: 0,
      target: -1, slot: -1, mid: 0, type: 0, dmg: 0, drain: 0 });
  }
  return { zones, flyers, zoneCount: 0, flyerCount: 0, nextId: 1, dropped: 0, team: TEAM.MONSTERS, hit: createHit(),
    hitFlyer: shootFlyers };
}

/** [C113] Empties the pool (round start: monsters.js resetMonsterPool) */
export function resetRangedFx(fx) {
  if (!fx) return;
  for (let i = 0; i < fx.zones.length; i++) { fx.zones[i].active = false; fx.zones[i].kind = RZONE.NONE; }
  for (let i = 0; i < fx.flyers.length; i++) fx.flyers[i].active = false;
  fx.zoneCount = 0; fx.flyerCount = 0; fx.nextId = 1; fx.dropped = 0;
}

/** [C113] The pool and the mech statuses into a state hash (defense.js hashDefense, only while signatures are in use) */
export function hashRangedFx(sim, add) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const p = mechs[i];
    add(p.slowT); add(p.slowMul); add(p.lockT); add(p.blind); add(p.blindT); add(p.ink); add(p.inkT); add(p.sway); add(p.swayT);
  }
  const fx = sim.monsters.fx;
  if (!fx) return;
  add(fx.nextId); add(fx.zoneCount); add(fx.flyerCount);
  for (let i = 0; i < fx.zones.length; i++) {
    const z = fx.zones[i];
    if (!z.active) continue;
    add(i); add(z.id); add(z.kind); add(z.x); add(z.z); add(z.r); add(z.t); add(z.dur); add(z.sx); add(z.sz); add(z.slot);
    add(z.type); add(z.dmg); add(z.mul); add(z.scale); add(z.tick);
  }
  for (let i = 0; i < fx.flyers.length; i++) {
    const f = fx.flyers[i];
    if (!f.active) continue;
    add(i); add(f.id); add(f.x); add(f.y); add(f.z); add(f.vx); add(f.vy); add(f.vz); add(f.hp); add(f.life); add(f.target);
    add(f.slot); add(f.dmg);
  }
}

function fxEvent(sim, slot, mid, kind, c, d, v, x, y, z) {
  const e = sim.events.push(EV.MONSTER_FX, slot, kind, c, x, y, z);
  if (e) { e.d = d; e.u = mid; e.v = v; }
  return e;
}

// ------------------------------------------------------------------------------------------------ statuses

/**
 * [C113] Puts status `which` (RSTATUS) on mech o: strength 0..1 (slow: the leg speed share), `seconds` long; a stronger /
 * longer one already running stays. event = a STATUS event (not for a pool's re-slow every tick)
 */
export function addStatus(sim, o, which, strength, seconds, slot, mid, event = true) {
  if (!o.alive || !(seconds > 0)) return;
  switch (which) {
    case RSTATUS.SLOW: {
      const mul = Math.round(Math.min(1, Math.max(0, strength)) * STATUS_STEPS) / STATUS_STEPS;
      o.slowMul = o.slowT > 0 ? Math.min(o.slowMul, mul) : mul;
      if (seconds > o.slowT) o.slowT = seconds;
      break;
    }
    case RSTATUS.LOCK: if (seconds > o.lockT) o.lockT = seconds; break;
    case RSTATUS.BLIND: if (strength > o.blind) o.blind = strength; if (seconds > o.blindT) o.blindT = seconds; break;
    case RSTATUS.INK: if (strength > o.ink) o.ink = strength; if (seconds > o.inkT) o.inkT = seconds; break;
    case RSTATUS.SWAY: if (strength > o.sway) o.sway = strength; if (seconds > o.swayT) o.swayT = seconds; break;
    default: return;
  }
  if (event) fxEvent(sim, slot, mid, RFX.STATUS, which, o.index, seconds, o.x, feetOf(sim.world.arena, o), o.z);
}

// ------------------------------------------------------------------------------------------------ the strike

/** Muzzle of monster m (its head ahead at heightShare x its height) -> _dir as a point */
function muzzle(sim, m, heightShare) {
  const R = sim.rules.defense;
  const fwd = m.radius * R.muzzleForwardShare;
  _dir.x = m.x - Math.sin(m.yaw) * fwd; _dir.y = m.height * heightShare; _dir.z = m.z - Math.cos(m.yaw) * fwd;
}

/** Where mech o will be in `ahead` s (its velocity of the last tick), kept inside the arena square -> _pt */
function leadPoint(sim, o, ahead) {
  const k = sim.dt > 0 ? ahead / sim.dt : 0;
  _pt.x = o.x + (o.x - o.prevX) * k; _pt.z = o.z + (o.z - o.prevZ) * k;
  const lim = sim.world.arena.half - sim.rules.mech.radius;
  _pt.x = _pt.x < -lim ? -lim : _pt.x > lim ? lim : _pt.x;
  _pt.z = _pt.z < -lim ? -lim : _pt.z > lim ? lim : _pt.z;
}

/**
 * [C113] The end of the wind-up of a ranged signature (monsters.js huntStrike, its cooldown already started; state ATTACK):
 * fires / throws / roars at the strike target. at = rsig.atk, damage = its damage x the monster's multipliers. Returns the
 * ATTACK state's length (s): strikeSeconds, the beam's beamSeconds.
 */
export function rangedStrike(sim, m, t, at, damage) {
  const g = at.rsig;
  const R = sim.rules.defense;
  const o = m.strikeTarget >= 0 ? sim.mechs[m.strikeTarget] : null;
  muzzle(sim, m, R.muzzleHeightShare);
  const mx = _dir.x, my = _dir.y, mz = _dir.z;
  fxEvent(sim, m.slot, m.id, RFX.CAST, g.kind, o ? o.index : -1, m.atk, mx, my, mz);
  if (!o || !o.alive) {
    const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0, mx, my, mz);
    if (e) e.u = m.id;
    return R.strikeSeconds;
  }
  const mul = m.dmgMul * m.atkNorm;
  switch (g.kind) {
    case RSIG.SLIME: case RSIG.DISCHARGE: case RSIG.INK: case RSIG.SPINE_FAN: {
      const dx = o.x - mx, dy = o.def.aimY + o.alt - my, dz = o.z - mz;
      const n = g.kind === RSIG.SPINE_FAN ? g.count : 1;
      for (let i = 0; i < n; i++) {
        const a = n > 1 ? -g.fanHalf + (2 * g.fanHalf * i) / (n - 1) : 0;   // fan round the vertical axis
        const c = Math.cos(a), s = Math.sin(a);
        shoot(sim, m, at, damage, mx, my, mz, dx * c + dz * s, dy, -dx * s + dz * c, g.kind === RSIG.SPINE_FAN ? 0 : g.kind);
      }
      break;
    }
    case RSIG.ROAR: roar(sim, m, at, g, damage); break;
    case RSIG.LOB: case RSIG.LAVA:
      leadPoint(sim, o, g.lead);
      addZone(sim, g.kind === RSIG.LOB ? RZONE.LOB : RZONE.LAVA_BALL, _pt.x, _pt.z, g.radius * m.scale, g.flightSeconds,
        m.slot, m.id, m.type, damage, mul, m.scale, mx, mz);
      break;
    case RSIG.GEYSER:
      leadPoint(sim, o, g.lead);
      addZone(sim, RZONE.GEYSER, _pt.x, _pt.z, g.radius * m.scale, g.warnSeconds, m.slot, m.id, m.type, damage, mul, m.scale, _pt.x, _pt.z);
      break;
    case RSIG.SWARM: spawnFlyers(sim, m, at, g, damage, o, mx, my, mz); break;
    case RSIG.BEAM:
      muzzle(sim, m, R.hunter.ranged.beamMuzzleShare);
      fxEvent(sim, m.slot, m.id, RFX.BEAM_ON, g.kind, o.index, g.reach, _dir.x, _dir.y, _dir.z);
      return g.beamSeconds;
    case RSIG.FLASH: flash(sim, m, g); break;
    default: break;
  }
  return R.strikeSeconds;
}

/** One projectile of a ranged signature (as monsters.js fire): effect `rfx` (RSIG kind, 0 = a plain hit) */
function shoot(sim, m, at, damage, mx, my, mz, dx, dy, dz, rfx) {
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (l < EPS) return;
  const v = at.projectileSpeed / l;
  const kind = WEAPON_KIND[at.kind];
  const p = sim.projectiles.spawn(mx, my, mz, dx * v, dy * v, dz * v, at.life, TEAM.MONSTERS, -1, damage, kind);
  if (p) {
    p.drain = at.shieldDrain;
    p.dmgKind = sim.world.damage.projectileKind[kind];
    p.rfx = rfx; p.rfxSlot = m.slot; p.rfxId = m.id; p.rfxType = m.type; p.rfxScale = m.scale;
  }
  const e = sim.events.push(EV.MONSTER_FIRE, m.slot, kind, 0, mx, my, mz);
  if (e) { e.u = m.id; e.d = m.atk; }
}

/**
 * [C113] A projectile with an effect (p.rfx) hit something (monsters.js monsterProjectileHit): a mech (slime / discharge /
 * ink statuses; discharge through any shield), or the ground (a slime pool). True = handled (the caller adds nothing).
 */
export function rangedProjectileHit(sim, p, hit) {
  // [C113 round 2] the switch turned off while it flew: a plain hit (no status the off path would never end)
  if (!sim.world.defense.sigOn) return false;
  const t = sim.world.defense.types[p.rfxType];
  const g = t ? t.rsig : null;
  if (!g) return false;
  if (hit.surface === SURFACE.MECH) {
    const o = sim.mechs[hit.index];
    const res = damageMechByMonster(sim, o, p.damage, p.drain, -1, p.sx, p.sz, hit.x, hit.y, hit.z, hit.zone, p.dmgKind,
      false, g.kind !== RSIG.DISCHARGE);
    if (res === MONSTER_HIT.NONE || res === MONSTER_HIT.EVADED) return true;
    const blocked = res >= 0;
    if (g.kind === RSIG.SLIME) {
      // [C113 round 2] a raised / covering shield stops it whole: no slow and no pool under the mech (its pool would
      // slow the shield holder anyway)
      if (!blocked) {
        addStatus(sim, o, RSTATUS.SLOW, g.slowShare, g.slowSeconds, p.rfxSlot, p.rfxId);
        slimePool(sim, p, g, o.x, o.z);
      }
    } else if (g.kind === RSIG.DISCHARGE) {
      addStatus(sim, o, RSTATUS.LOCK, 1, g.lockSeconds, p.rfxSlot, p.rfxId);
    } else if (g.kind === RSIG.INK && !blocked) {
      addStatus(sim, o, RSTATUS.INK, g.inkStrength, g.inkSeconds, p.rfxSlot, p.rfxId);
    }
    return true;
  }
  if (g.kind === RSIG.SLIME && hit.surface === SURFACE.GROUND) slimePool(sim, p, g, hit.x, hit.z);
  return false;
}

function slimePool(sim, p, g, x, z) {
  if (!(g.puddleRadius > 0 && g.puddleSeconds > 0)) return;
  addZone(sim, RZONE.SLIME, x, z, g.puddleRadius * p.rfxScale, g.puddleSeconds, p.rfxSlot, p.rfxId, p.rfxType, 0, 1, p.rfxScale, x, z);
}

// ------------------------------------------------------------------------------------------------ zones

/** A new zone (ZONE_ON); null when the pool is full (fx.dropped counts it) */
function addZone(sim, kind, x, z, r, seconds, slot, mid, type, dmg, mul, scale, sx, sz) {
  const fx = sim.monsters.fx;
  if (!fx) return null;
  const list = fx.zones;
  let zn = null, k = -1;
  for (let i = 0; i < list.length; i++) if (!list[i].active) { zn = list[i]; k = i; break; }
  if (!zn) { fx.dropped++; return null; }
  zn.active = true; zn.id = fx.nextId; fx.nextId = (fx.nextId % 0xffff) + 1;
  zn.kind = kind; zn.x = x; zn.z = z; zn.r = r; zn.t = seconds; zn.dur = seconds; zn.sx = sx; zn.sz = sz;
  zn.slot = slot; zn.mid = mid; zn.type = type; zn.dmg = dmg; zn.mul = mul; zn.scale = scale;
  zn.tick = kind === RZONE.LAVA ? sim.world.defense.types[type].rsig.burnPeriod : 0;
  fx.zoneCount++;
  fxEvent(sim, slot, mid, RFX.ZONE_ON, kind, k, r, x, 0, z);
  return zn;
}

/** The zone in pool slot k turns into `kind` (a ball's pool, a geyser's column) for `seconds`, radius r */
function morphZone(sim, zn, k, kind, r, seconds) {
  zn.kind = kind; zn.r = r; zn.t = seconds; zn.dur = seconds; zn.sx = zn.x; zn.sz = zn.z;
  zn.tick = kind === RZONE.LAVA ? sim.world.defense.types[zn.type].rsig.burnPeriod : 0;
  fxEvent(sim, zn.slot, zn.mid, RFX.ZONE_ON, kind, k, r, zn.x, 0, zn.z);
}

function endZone(sim, zn, k) {
  const fx = sim.monsters.fx;
  zn.active = false;
  fx.zoneCount--;
  fxEvent(sim, zn.slot, zn.mid, RFX.ZONE_OFF, zn.kind, k, zn.r, zn.x, 0, zn.z);
  zn.kind = RZONE.NONE;
}

/** Mech o stands on the ground (not in a jump / flight / on a roof: impacts and pools miss it) */
const grounded = (sim, o) => feetOf(sim.world.arena, o) <= sim.rules.defense.hunter.attacks.leapAirTolerance;

/** Throws mech o `dist` m along (ux, uz) in knockStep steps (as monsters.js throwMech: out of obstacles, on the island) */
function throwMech(sim, o, ux, uz, dist) {
  const H = sim.rules.defense.hunter.attacks;
  const step = sim.world.act ? sim.world.act.stepHeight : H.knockStepHeight;
  const n = H.knockStep > 0 ? Math.max(1, Math.ceil(dist / H.knockStep)) : 1;
  for (let i = 0; i < n; i++) knockMech(sim, o, ux, uz, dist / n, step, true);
}

/**
 * An impact at zone zn (a lob / lava ball landing, a geyser bursting): every grounded mech within radius + mech radius
 * takes dmg x (1 - falloff x distance share) (cover: a shield facing the impact point may block it; the geyser comes from
 * below: cover false) and is thrown knockback x the same share outwards (x blockedKnockShare when blocked). Returns the
 * mechs reached (MONSTER_ATTACK per mech, IMPACT event)
 */
function impact(sim, zn, k, g, cover) {
  const H = sim.rules.defense.hunter.attacks;
  const mechR = sim.rules.mech.radius;
  const hy = sim.rules.defense.hunter.ranged.hitHeight;
  const reach = zn.r + mechR;
  const mechs = sim.mechs;
  let hits = 0;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || !grounded(sim, o)) continue;
    const dx = o.x - zn.x, dz = o.z - zn.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reach) continue;
    const share = 1 - g.falloff * (reach > EPS ? d / reach : 0);
    const ux = d > EPS ? dx / d : 1, uz = d > EPS ? dz / d : 0;
    const hx = o.x - ux * mechR, hz = o.z - uz * mechR;
    const dmg = zn.dmg * share;
    const res = damageMechByMonster(sim, o, dmg, 0, zn.slot, zn.x, zn.z, hx, hy, hz, -1, -1, true, cover);
    if (res === MONSTER_HIT.NONE) continue;
    hits++;
    const e = sim.events.push(EV.MONSTER_ATTACK, zn.slot, o.index, res === MONSTER_HIT.HIT ? dmg : 0, hx, hy, hz);
    if (e) { e.d = res >= 0 ? res : -1; e.u = zn.mid; if (res >= 0) e.f |= EV_FLAG.BLOCKED; }
    if (res === MONSTER_HIT.EVADED || !o.alive || o.protect > 0 || !(g.knockback > 0)) continue;
    throwMech(sim, o, ux, uz, g.knockback * share * (res >= 0 ? H.blockedKnockShare : 1));
  }
  fxEvent(sim, zn.slot, zn.mid, RFX.IMPACT, hits, k, zn.r, zn.x, 0, zn.z);
  return hits;
}

/** One tick of zone zn (pool slot k) */
function stepZone(sim, zn, k, dt) {
  const g = sim.world.defense.types[zn.type].rsig;
  zn.t -= dt;
  const over = zn.t <= SNAP;
  const mechs = sim.mechs;
  switch (zn.kind) {
    case RZONE.SLIME:
      for (let i = 0; i < mechs.length; i++) {
        const o = mechs[i];
        if (!o.alive || !grounded(sim, o)) continue;
        const dx = o.x - zn.x, dz = o.z - zn.z;
        if (dx * dx + dz * dz > zn.r * zn.r) continue;
        addStatus(sim, o, RSTATUS.SLOW, g.puddleSlowShare, g.puddleLinger, zn.slot, zn.mid, !(o.slowT > 0));
      }
      break;
    case RZONE.LAVA:
      zn.tick -= dt;
      if (zn.tick <= SNAP) {
        zn.tick += g.burnPeriod > 0 ? g.burnPeriod : dt;
        const burn = g.burnDps * (g.burnPeriod > 0 ? g.burnPeriod : dt) * zn.mul;
        const hy = sim.rules.defense.hunter.ranged.hitHeight;
        for (let i = 0; i < mechs.length; i++) {
          const o = mechs[i];
          if (!o.alive || !grounded(sim, o)) continue;
          const dx = o.x - zn.x, dz = o.z - zn.z;
          if (dx * dx + dz * dz > zn.r * zn.r) continue;
          // from the mech's own feet: no shield faces the ground
          const res = damageMechByMonster(sim, o, burn, 0, zn.slot, o.x, o.z, o.x, hy, o.z, -1, -1, false, false);
          if (res !== MONSTER_HIT.NONE) fxEvent(sim, zn.slot, zn.mid, RFX.BURN, res === MONSTER_HIT.HIT ? burn : 0, o.index, 0, o.x, hy, o.z);
        }
      }
      break;
    case RZONE.LOB:
      if (over) { impact(sim, zn, k, g, true); endZone(sim, zn, k); }
      return;
    case RZONE.LAVA_BALL:
      if (over) {
        impact(sim, zn, k, g, true);
        if (g.puddleRadius > 0 && g.puddleSeconds > 0) morphZone(sim, zn, k, RZONE.LAVA, g.puddleRadius * zn.scale, g.puddleSeconds);
        else endZone(sim, zn, k);
      }
      return;
    case RZONE.GEYSER:
      if (over) {
        impact(sim, zn, k, g, false);
        if (g.columnSeconds > 0) morphZone(sim, zn, k, RZONE.COLUMN, zn.r, g.columnSeconds);
        else endZone(sim, zn, k);
      }
      return;
    default: break;
  }
  if (over) endZone(sim, zn, k);
}

// ------------------------------------------------------------------------------------------------ roar, flash, beam

/** The roar's cone (see the header) */
function roar(sim, m, at, g, damage) {
  const mechR = sim.rules.mech.radius;
  const reach = m.radius + g.reach * m.scale + mechR;
  const cosArc = Math.cos(g.halfArc);
  const fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw);
  const hy = sim.rules.defense.hunter.ranged.hitHeight;
  const mechs = sim.mechs;
  let hits = 0;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || o.protect > 0) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reach || d < EPS || (dx * fx + dz * fz) / d < cosArc) continue;
    hits++;
    const ux = dx / d, uz = dz / d;
    const shielded = raisedShieldCover(sim, o, m.x, m.z) >= 0;
    if (damage > 0) {
      const res = damageMechByMonster(sim, o, damage, at.shieldDrain, m.slot, m.x, m.z, o.x - ux * mechR, hy, o.z - uz * mechR);
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, o.index, res === MONSTER_HIT.HIT ? damage : 0, o.x - ux * mechR, hy, o.z - uz * mechR);
      if (e) { e.d = res >= 0 ? res : -1; e.u = m.id; if (res >= 0) e.f |= EV_FLAG.BLOCKED; }
    }
    if (!o.alive) continue;
    if (g.knockback > 0) throwMech(sim, o, ux, uz, g.knockback * (shielded ? g.shieldKnockShare : 1));
    addStatus(sim, o, RSTATUS.SWAY, g.swayStrength, g.swaySeconds, m.slot, m.id);
  }
  fxEvent(sim, m.slot, m.id, RFX.ROAR, hits, -1, g.reach * m.scale, m.x, m.height * sim.rules.defense.hunter.ranged.beamMuzzleShare, m.z);
}

/** The lure's flash (see the header) */
function flash(sim, m, g) {
  const R = sim.rules;
  const RR = R.defense.hunter.ranged;
  muzzle(sim, m, RR.beamMuzzleShare);
  const lx = _dir.x, ly = _dir.y, lz = _dir.z;
  const hit = sim.monsters.fx ? sim.monsters.fx.hit : null;
  const mechs = sim.mechs;
  let n = 0;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || o.protect > 0) continue;
    const torso = o.legYaw + o.twist;
    eyePosition(o.x, o.z, torso, R.mech, _eye, sim.world.arena);
    _eye.y += o.alt;
    const dx = lx - _eye.x, dy = ly - _eye.y, dz = lz - _eye.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > g.reach || d < EPS) continue;
    // [C113 round 2] the torso's yaw to the lure (pitch not counted: a mech looking at a tall lurer from close by has it
    // high in the cockpit glass); full within flashFullShare of the cone, falling to 0 at its edge
    const off = Math.abs(angleDiff(torso, yawOf(dx, dz)));
    const full = g.coneHalf * RR.flashFullShare;
    let share = off <= full ? 1 : g.coneHalf > full + EPS ? (g.coneHalf - off) / (g.coneHalf - full) : 0;
    if (!(share > 0)) continue;
    // a line of sight from the lure to the eye (the mech's own body does not count)
    if (hit && castSegment(sim, lx, ly, lz, _eye.x, _eye.y, _eye.z, TEAM.MONSTERS, hit)
      && !(hit.surface === SURFACE.MECH && hit.index === o.index)) continue;
    if (raisedShieldCover(sim, o, m.x, m.z) >= 0) share *= g.shieldShare;
    const seconds = g.blindSeconds * share;
    if (seconds < RR.lowFlashSeconds) continue;
    addStatus(sim, o, RSTATUS.BLIND, share, seconds, m.slot, m.id);
    n++;
  }
  fxEvent(sim, m.slot, m.id, RFX.FLASH, n, -1, g.reach, lx, ly, lz);
}

/**
 * [C113] Beam of monster m for one tick (monsters.js stepHunter, state ATTACK of a beam signature): from its head along its
 * facing, range m (cut at the first obstacle), every mech within width x size / 2 + mech radius of the line takes
 * damage per s x dt (a raised / covering shield takes it: shieldDrain; no evasion per tick). Events carry EV_FLAG.BEAM.
 */
export function stepBeam(sim, m, at, dt) {
  const g = at.rsig;
  const RR = sim.rules.defense.hunter.ranged;
  muzzle(sim, m, RR.beamMuzzleShare);
  const mx = _dir.x, my = _dir.y, mz = _dir.z;
  const fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw);
  let len = g.reach;
  const hit = sim.monsters.fx ? sim.monsters.fx.hit : null;
  if (hit && castSegment(sim, mx, my, mz, mx + fx * len, RR.hitHeight, mz + fz * len, TEAM.MONSTERS, hit)
    && hit.surface !== SURFACE.MECH) len *= hit.t;
  const half = (g.width * m.scale) / 2 + sim.rules.mech.radius;
  const dmg = at.damage * m.dmgMul * m.atkNorm * dt;
  if (!(dmg > 0)) return;
  const ev = sim.events;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive) continue;
    const ax = o.x - mx, az = o.z - mz;
    const along = ax * fx + az * fz;
    if (along < 0 || along > len) continue;
    const side = ax * -fz + az * fx;
    if (Math.abs(side) > half) continue;
    const hx = mx + fx * along, hz = mz + fz * along;
    ev.flags = EV_FLAG.BEAM;
    damageMechByMonster(sim, o, dmg, at.shieldDrain, m.slot, m.x, m.z, hx, RR.hitHeight, hz, -1, -1, false, true);
    ev.flags = 0;
  }
}

/** [C113] The beam stopped (its time is over / the monster died / was stunned): BEAM_OFF */
export function endBeam(sim, m) {
  fxEvent(sim, m.slot, m.id, RFX.BEAM_OFF, 0, -1, 0, m.x, 0, m.z);
}

// ------------------------------------------------------------------------------------------------ swarm

function spawnFlyers(sim, m, at, g, damage, o, mx, my, mz) {
  const fx = sim.monsters.fx;
  if (!fx) return;
  const RR = sim.rules.defense.hunter.ranged;
  const base = Math.atan2(-(o.x - mx), -(o.z - mz));   // yaw towards the mech (0 = -Z, + = left)
  const n = g.count;
  const climb = RR.flyerClimbShare;
  const flat = Math.sqrt(Math.max(0, 1 - climb * climb));
  for (let i = 0; i < n; i++) {
    let f = null, k = -1;
    for (let j = 0; j < fx.flyers.length; j++) if (!fx.flyers[j].active) { f = fx.flyers[j]; k = j; break; }
    if (!f) { fx.dropped++; return; }
    const yaw = base + (n > 1 ? -g.spreadHalf + (2 * g.spreadHalf * i) / (n - 1) : 0);
    f.active = true; f.id = fx.nextId; fx.nextId = (fx.nextId % 0xffff) + 1;
    f.x = f.px = mx; f.y = f.py = my; f.z = f.pz = mz;
    f.vx = -Math.sin(yaw) * flat * g.flyerSpeed; f.vy = climb * g.flyerSpeed; f.vz = -Math.cos(yaw) * flat * g.flyerSpeed;
    f.hp = f.maxHp = g.flyerHp; f.life = g.flyerLife; f.target = o.index; f.slot = m.slot; f.mid = m.id; f.type = m.type;
    f.dmg = damage; f.drain = at.shieldDrain;
    fx.flyerCount++;
    fxEvent(sim, m.slot, m.id, RFX.FLYER_ON, 0, k, 0, mx, my, mz);
  }
}

function endFlyer(sim, f, k, kind, v) {
  f.active = false;
  sim.monsters.fx.flyerCount--;
  fxEvent(sim, f.slot, f.mid, kind, 0, k, v, f.x, f.y, f.z);
}

/** One tick of flyer f (pool slot k): homing, flight, a body hit (bite) or any other surface (gone), its life */
function stepFlyer(sim, f, k, dt) {
  const g = sim.world.defense.types[f.type].rsig;
  const RR = sim.rules.defense.hunter.ranged;
  f.px = f.x; f.py = f.y; f.pz = f.z;
  f.life -= dt;
  if (f.life <= SNAP) { endFlyer(sim, f, k, RFX.FLYER_GONE, -1); return; }
  const o = f.target >= 0 ? sim.mechs[f.target] : null;
  let speed = Math.sqrt(f.vx * f.vx + f.vy * f.vy + f.vz * f.vz);
  if (speed < EPS) speed = g.flyerSpeed;
  if (o && o.alive) {   // turn towards its aim point by at most turnRate x dt (lerp of the directions, normalised)
    const ty = o.def.aimY + o.alt + RR.flyerAimHeight;   // as monsters.js fire: a jumping mech / one on a roof
    let dx = o.x - f.x, dy = ty - f.y, dz = o.z - f.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > EPS) {
      dx /= d; dy /= d; dz /= d;
      const ux = f.vx / speed, uy = f.vy / speed, uz = f.vz / speed;
      const cos = Math.max(-1, Math.min(1, ux * dx + uy * dy + uz * dz));
      const angle = Math.acos(cos);
      const turn = g.turnRate * dt;
      const a = angle <= turn || angle < EPS ? 1 : turn / angle;
      let nx = ux + (dx - ux) * a, ny = uy + (dy - uy) * a, nz = uz + (dz - uz) * a;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (l > EPS) { nx /= l; ny /= l; nz /= l; f.vx = nx * g.flyerSpeed; f.vy = ny * g.flyerSpeed; f.vz = nz * g.flyerSpeed; }
    }
  }
  const nx = f.x + f.vx * dt, ny = f.y + f.vy * dt, nz = f.z + f.vz * dt;
  const hit = sim.monsters.fx.hit;
  if (castSegment(sim, f.x, f.y, f.z, nx, ny, nz, TEAM.MONSTERS, hit)) {
    f.x = hit.x; f.y = hit.y; f.z = hit.z;
    if (hit.surface === SURFACE.MECH) {
      const b = sim.mechs[hit.index];
      damageMechByMonster(sim, b, f.dmg, f.drain, f.slot, f.px, f.pz, hit.x, hit.y, hit.z, hit.zone, -1, true, true);
      endFlyer(sim, f, k, RFX.FLYER_HIT, hit.index);
    } else endFlyer(sim, f, k, RFX.FLYER_GONE, -1);
    return;
  }
  f.x = nx; f.y = ny; f.z = nz;
}

/**
 * [C113] A mechs' projectile p moving to (nx, ny, nz) this tick passes a flyer (within its flyerRadius + flyerShotSlack):
 * the nearest along the way takes p.damage (FLYER_DOWN at 0 HP, v = the shooter). True = p is spent (projectiles.js removes
 * it). Called through sim.monsters.fx.hitFlyer only while flyers fly (fx.flyerCount > 0).
 */
export function shootFlyers(sim, p, nx, ny, nz) {
  const fx = sim.monsters.fx;
  if (!fx || fx.flyerCount <= 0 || p.team === fx.team) return false;
  const slack = sim.rules.defense.hunter.ranged.flyerShotSlack;
  const types = sim.world.defense.types;
  const ax = p.x, ay = p.y, az = p.z;
  const bx = nx - ax, by = ny - ay, bz = nz - az;
  const ll = bx * bx + by * by + bz * bz;
  let best = -1, bestT = Infinity;
  for (let i = 0; i < fx.flyers.length; i++) {
    const f = fx.flyers[i];
    if (!f.active) continue;
    const r = types[f.type].rsig.flyerRadius + slack;
    const cx = f.x - ax, cy = f.y - ay, cz = f.z - az;
    let t = ll > EPS ? (cx * bx + cy * by + cz * bz) / ll : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = cx - bx * t, ey = cy - by * t, ez = cz - bz * t;
    if (ex * ex + ey * ey + ez * ez > r * r || t >= bestT) continue;
    best = i; bestT = t;
  }
  if (best < 0) return false;
  const f = fx.flyers[best];
  f.hp -= p.damage;
  if (f.hp <= 0) endFlyer(sim, f, best, RFX.FLYER_DOWN, p.owner);
  return true;
}

// ------------------------------------------------------------------------------------------------ per tick

/**
 * [C113] One tick of the ranged signatures' world (monsters.js stepMonsters, only while def.sigOn): the mech statuses
 * fade (a wreck loses them), the zones (pools act, warnings burst) and the flyers
 */
export function stepRangedFx(sim, dt) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const p = mechs[i];
    if (!p.alive) { if (p.slowT > 0 || p.lockT > 0 || p.blindT > 0 || p.inkT > 0 || p.swayT > 0) clearMechStatus(p); continue; }
    stepMechStatus(p, dt);
  }
  const fx = sim.monsters.fx;
  if (!fx) return;
  if (fx.zoneCount > 0) {
    const zs = fx.zones;
    for (let k = 0; k < zs.length; k++) if (zs[k].active) stepZone(sim, zs[k], k, dt);
  }
  if (fx.flyerCount > 0) {
    const fs = fx.flyers;
    for (let k = 0; k < fs.length; k++) if (fs[k].active) stepFlyer(sim, fs[k], k, dt);
  }
}

/** [C113] View / bots helper: the zone kinds that fly (start point travels) - re-exported for the net code */
export { zoneFlies };
