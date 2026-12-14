// STEEL MEN: Crew - [C112] Monster Hunter signature moves: the light part (phase numbers, end reasons and the small
// predicates) WITHOUT imports, so lock.js, AimAssist and the bots may use it without an import cycle through monsters.js
// (C112 round 3: lock.js -> monsters.js -> structures.js ran structures.js's module code before raycast.js was ready).
// monsters.js re-exports everything here; the moves themselves live in monsters.js "Signature moves"
// (docs/notes/c112-hunter-signatures.md, docs/monster-hunter/GUIDE.md "Podpisy"). Keep this file free of imports.

/** [C112] Signature phases (m.sig; 5 bits on the wire, protocol v27 - at most 31) */
export const SIG = Object.freeze({
  NONE: 0, ROLL_CURL: 1, ROLL: 2, ROLL_CRASH: 3, ROLL_UNCURL: 4,
  BURROW_DIG: 5, BURROW_UNDER: 6, BURROW_WARN: 7, BURROW_SURFACE: 8,
  DIVE_RUN: 9, DIVE_SINK: 10, DIVE_UNDER: 11, DIVE_WARN: 12,
  PULL_AIM: 13, PULL_SHOT: 14, PULL_DRAG: 15, PULL_BITE: 16,
  HEADS_WIND: 17, HEADS_BITE: 18,
});
/** [C112] Last body phase (m.sig 1..SIG_BODY_LAST = the body is busy with its signature; HEADS_* are the second head's) */
export const SIG_BODY_LAST = SIG.PULL_BITE;
/** [C112] Why a signature move ended (MONSTER_SIG v with b = 0) */
export const SIG_END = Object.freeze({ DONE: 0, CRASH: 1, SHIELD: 2, MISSED: 3, BROKEN: 4, TIMEOUT: 5, KILLED: 6, PINNED: 7,
  STUNNED: 8, RESET: 9 });
/** [C112] HUNT_HOOK bit of a second head's bite (MONSTER_ATTACK v; above HUNT_HOOK's own bits) */
export const HUNT_HOOK_HEAD2 = 128;

/** [C112] Is type t's signature in use now (its data enabled, or the dev switch)? */
export function sigActive(def, t) {
  return !!t.sig && (t.sig.enabled || def.sigForce === true);
}

/** [C112] Monster m is under the ground / the sea (no hits, no collisions, not targetable) */
export function sigHidden(m) {
  const s = m.sig;
  return s === SIG.BURROW_UNDER || s === SIG.BURROW_WARN || s === SIG.DIVE_UNDER || s === SIG.DIVE_WARN;
}

/** [C112] The body is busy with a signature move (not the twin heads' phases) */
export const sigBody = (m) => m.sig > SIG.NONE && m.sig <= SIG_BODY_LAST;

/**
 * [C112] Monster m is hidden AND signatures are in use in this match (lock.js, AimAssist, bots): with every signature
 * off it is always false without looking at m (the path stays byte for byte as before C112)
 */
export function hiddenForTargets(sim, m) {
  return sim.world.defense?.sigOn === true && sigHidden(m);
}

// ------------------------------------------------------------------------------------------------ [C113] ranged signatures
// Block C113 (docs/notes/c113-hunter-ranged-signatures.md): every Monster Hunter type's own ranged attack. Prepared per type
// from data monsters.<id>.rangedSignature (defenseWorld.js prepareRangedSignature) and hung on the attack it replaces
// (attack.rsig); the moves live in monsterRanged.js. Off (enabled false, no dev switch) = the plain projectile as before.

/** [C113] Ranged signature kinds (data rangedSignature.kind -> rsig.kind) */
export const RSIG = Object.freeze({ SLIME: 1, SPINE_FAN: 2, ROAR: 3, DISCHARGE: 4, LOB: 5, SWARM: 6, INK: 7, BEAM: 8, FLASH: 9,
  LAVA: 10, GEYSER: 11 });

/** [C113] Kinds of the ground zones (sim.monsters.fx.zones[i].kind; 3 bits on the wire) */
export const RZONE = Object.freeze({ NONE: 0, SLIME: 1, LAVA: 2, LOB: 3, LAVA_BALL: 4, GEYSER: 5, COLUMN: 6 });
/** [C113] A zone kind that is something in flight (its start point sx / sz matters: the drawn arc) */
export const zoneFlies = (k) => k === RZONE.LOB || k === RZONE.LAVA_BALL;
/** [C113] A zone kind that warns of a coming impact (LeapMarkers draws its circle; bots run out of it) */
export const zoneWarns = (k) => k === RZONE.LOB || k === RZONE.LAVA_BALL || k === RZONE.GEYSER;

/** [C113] What a MONSTER_FX event reports (ev.b) */
export const RFX = Object.freeze({ CAST: 1, ZONE_ON: 2, ZONE_OFF: 3, IMPACT: 4, STATUS: 5, FLYER_ON: 6, FLYER_DOWN: 7,
  FLYER_HIT: 8, FLYER_GONE: 9, BEAM_ON: 10, BEAM_OFF: 11, ROAR: 12, FLASH: 13, BURN: 14 });

/** [C113] Mech statuses of the ranged signatures (MONSTER_FX STATUS: ev.d = which; mech fields: see clearMechStatus) */
export const RSTATUS = Object.freeze({ SLOW: 1, LOCK: 2, BLIND: 3, INK: 4, SWAY: 5 });
/** [C113] Steps of a status strength 0..1 (slow leg share, blind, ink, sway): the simulation keeps slowMul in them and
 * the wire carries each as a u8 of them (protocol.js) - one value for both (round 2) */
export const STATUS_STEPS = 255;
/** MONSTER_ATTACK.b of a strike that hit nothing (monsters.js, monsterRanged.js; round 2: one constant) */
export const WHIFF = -2;

/** [C113] Is the ranged signature on attack `at` in use now (data enabled, or the dev switch; def.sigOn guards it all)? */
export function rsigOn(def, at) {
  const g = at.rsig;
  return !!g && def.sigOn === true && (g.enabled || def.sigForce === true);
}

/**
 * [C113] The attack monster code runs for attacks[k]: its ranged signature's attack (rsig.atk: own windup, cooldown,
 * window, damage) while that is in use, else the attack itself (always so with every signature off)
 */
export function huntAtk(def, at) {
  return def.sigOn === true && at.rsig && rsigOn(def, at) ? at.rsig.atk : at;
}

/** [C112 + C113] Some type's movement or ranged signature is enabled in the data (def.sigOn without the dev switch) */
export function anySigEnabled(types) {
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    if ((t.sig && t.sig.enabled) || (t.rsig && t.rsig.enabled)) return true;
  }
  return false;
}

/**
 * [C113] Mech statuses of the ranged signatures back to rest (mech.js createMech / resetMech; 0 / 1 whenever they are off):
 * slowT s left x slowMul (leg speed; mech.js legSpeedShare), lockT s of a locked shield (canRaiseShield), blind / ink /
 * sway 0..1 fading linearly to 0 over blindT / inkT / swayT s (view, bots; sway also the aim: aim.js)
 */
export function clearMechStatus(p) {
  p.slowT = 0; p.slowMul = 1; p.lockT = 0;
  p.blind = 0; p.blindT = 0; p.ink = 0; p.inkT = 0; p.sway = 0; p.swayT = 0;
}

const STATUS_SNAP = 1e-6;   // s: a status timer within this of 0 is over (float sums of dt)

/** One linear fade step: value v with T s left -> its value after dt (0 at the end) */
const fadeStep = (v, T, dt) => (T > dt + STATUS_SNAP ? v * ((T - dt) / T) : 0);

/**
 * [C113] One tick of the mech statuses (host: monsterRanged.js stepRangedFx; client prediction: the same function, so slow /
 * lock end on the same tick). Pure, no allocation.
 */
export function stepMechStatus(p, dt) {
  if (p.slowT > 0) { p.slowT -= dt; if (p.slowT <= STATUS_SNAP) { p.slowT = 0; p.slowMul = 1; } }
  if (p.lockT > 0) { p.lockT -= dt; if (p.lockT <= STATUS_SNAP) p.lockT = 0; }
  if (p.blindT > 0) { p.blind = fadeStep(p.blind, p.blindT, dt); p.blindT -= dt; if (p.blindT <= STATUS_SNAP) { p.blindT = 0; p.blind = 0; } }
  if (p.inkT > 0) { p.ink = fadeStep(p.ink, p.inkT, dt); p.inkT -= dt; if (p.inkT <= STATUS_SNAP) { p.inkT = 0; p.ink = 0; } }
  if (p.swayT > 0) { p.sway = fadeStep(p.sway, p.swayT, dt); p.swayT -= dt; if (p.swayT <= STATUS_SNAP) { p.swayT = 0; p.sway = 0; } }
}

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/**
 * [C113] Aim sway of mech p (a roar shook its aim): yaw / pitch offsets (rad) into out, a sum-free sine of the match time
 * per axis (S = rules.defense.hunter.ranged.sway: yawDeg, pitchDeg, hz, hz2, idPhase) x p.sway - deterministic, the
 * simulation (aim.js) and the view (camera) alike. p.sway 0 = 0 / 0.
 */
export function swayAngles(S, p, time, out) {
  const k = p.sway > 0 ? p.sway : 0;
  if (k === 0) { out.yaw = 0; out.pitch = 0; return out; }
  const ph = (p.index | 0) * S.idPhase;
  out.yaw = k * S.yawDeg * DEG * Math.sin(TAU * S.hz * time + ph);
  out.pitch = k * S.pitchDeg * DEG * Math.sin(TAU * S.hz2 * time + ph * 2);
  return out;
}
