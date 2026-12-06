// STEEL MEN: Crew - builds the simulation's static world and prepared balance from data (balance.json, the arena
// layout data/arenas/<id>.json, the resolved match) and rules (ARENA_SIM, MECH_SHAPE, TARGET_SHAPES, ARENA_AI passed
// in by the caller). Runs once per ArenaSim (allocation is fine here).
// Degrees from the data become radians; weapon / target / mech references are resolved to objects.

import { DEG_TO_RAD } from './math.js';

/** Weapon type ids (projectile.kind, view tracer style) */
export const WEAPON_KIND = Object.freeze({ projectile: 0, rapid: 1, enemy: 2 });

function prepareWeapon(id, w) {
  if (!w) throw new Error(`balance: unknown weapon "${id}"`);
  return {
    id,
    type: w.type,
    kind: WEAPON_KIND[w.type] ?? WEAPON_KIND.projectile,
    damage: w.damage,
    fireInterval: w.fireInterval,
    projectileSpeed: w.projectileSpeed,
    spread: (w.spreadDeg ?? 0) * DEG_TO_RAD,
    heatPerShot: w.heatPerShot ?? 0,
    range: w.range,
    life: w.range / w.projectileSpeed,
    magazine: w.magazine ?? 0,          // 0 = no magazine (fires until heat stops it)
    reloadTime: w.reloadTime ?? 0,
    optimalRange: w.optimalRange ?? w.range,   // the AI tries to fight at about this distance
  };
}

/**
 * Mech definition: balance.mechs.<id> (speeds, part HP, weapons per mount) + the body (rules.mech: parts, mounts).
 * Player and AI mechs use the same definitions.
 */
function prepareMech(id, m, weapons, shape, damage) {
  const parts = shape.parts.map((p) => {
    const hp = m.parts?.[p.id];
    if (!(hp > 0)) throw new Error(`balance: mech "${id}" has no HP for part "${p.id}"`);
    const [x0, y0, z0, x1, y1, z1] = p.box;
    return {
      id: p.id, role: p.role, frame: p.frame, box: p.box, hp,
      torsoFrame: p.frame === 'torso',
      cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, cz: (z0 + z1) / 2,
      hitWeight: damage.hitWeights?.[p.id] ?? 0,
    };
  });
  const partIndex = (pid) => {
    const i = parts.findIndex((p) => p.id === pid);
    if (i < 0) throw new Error(`mech shape: unknown part "${pid}"`);
    return i;
  };
  const legParts = [];
  let corePart = -1;
  let bound = shape.radius;
  let maxHp = 0;
  parts.forEach((p, i) => {
    if (p.role === 'leg') legParts.push(i);
    if (p.role === 'core') corePart = i;
    const [x0, , z0, x1, , z1] = p.box;
    bound = Math.max(bound, Math.hypot(Math.max(Math.abs(x0), Math.abs(x1)), Math.max(Math.abs(z0), Math.abs(z1))));
    maxHp += p.hp;
  });
  if (corePart < 0) throw new Error('mech shape: no part with role "core"');
  const loadout = m.weapons ?? [];
  const mounts = shape.mounts.map((mt, i) => {
    const wid = loadout[i];
    return {
      index: i,
      part: partIndex(mt.part),
      trigger: mt.trigger,
      muzzle: mt.muzzle,
      weapon: wid ? (weapons[wid] ?? prepareWeapon(wid, null)) : null,   // null = empty mount
    };
  });
  return {
    id,
    parts,
    legParts,
    corePart,
    mounts,
    bound,                // ground radius around the pivot that contains every part (broad phase of hit tests)
    maxHp,                // sum of part HP (HUD integrity)
    aimY: parts[corePart].cy,   // height of the core's centre (AI aim, turret aim)
    walkSpeed: m.walkSpeed,
    reverseSpeed: m.reverseSpeed,
    sprintSpeed: m.sprintSpeed,
    strafeSpeed: m.walkSpeed * (m.strafeSpeedShare ?? 0),   // side step (0 = this mech cannot strafe)
    legAlignRate: (m.legAlignRateDeg ?? 0) * DEG_TO_RAD,     // legs turning towards the torso (legsAlign)
    accel: m.accel,
    brake: m.brake,
    legTurnRate: m.legTurnRateDeg * DEG_TO_RAD,
    legTurnRateAtSprint: m.legTurnRateAtSprintDeg * DEG_TO_RAD,
    twistMax: m.torsoTwistMaxDeg * DEG_TO_RAD,
    twistRate: m.torsoTwistRateDeg * DEG_TO_RAD,
    pitchUp: m.pitchUpDeg * DEG_TO_RAD,
    pitchDown: m.pitchDownDeg * DEG_TO_RAD,
    pitchRate: m.pitchRateDeg * DEG_TO_RAD,
    sprintHeatPerSec: m.sprintHeatPerSec ?? 0,
  };
}

/** AI difficulty level (balance.ai.difficulty.<id>): degrees -> radians */
function prepareDifficulty(id, d) {
  if (!d) throw new Error(`balance: unknown AI difficulty "${id}"`);
  return {
    id,
    reactionTime: d.reactionTime,          // s of line of sight before the first shot
    aimError: d.aimErrorDeg * DEG_TO_RAD,  // max random aim offset (drifts)
    leadTarget: d.leadTarget,              // 0..1 share of the target's motion led
    fireCone: d.fireConeDeg * DEG_TO_RAD,  // fires when the torso is within this of the aim point
    aimRateShare: d.aimRateShare,          // share of the torso turn rate the AI uses
    heatStopShare: d.heatStopShare,        // never fires a shot that would take the heat past this share
    coverHeatShare: d.coverHeatShare,      // seeks cover above this heat share (>= 1 = never)
    retreatBelow: d.retreatBelow,          // retreats below this share of core HP (0 = never)
    sightRange: d.sightRange,
    preferredRangeShare: d.preferredRangeShare,   // x the weapons' optimal range
    burstSeconds: d.burstSeconds ?? 0,     // rapid fire in bursts of this length (0 = hold) ...
    burstPause: d.burstPause ?? 0,         // ... with this pause
  };
}

/** Damage rules (balance.damage) */
function prepareDamage(d) {
  return {
    legDamagedMinSpeed: d.legDamagedMinSpeed,   // speed share of a leg at 1 HP (linear up to 1 at full HP)
    oneLegSpeed: d.oneLegSpeed,                 // speed share with one leg destroyed (x the other leg's share)
    leglessTurnShare: d.leglessTurnShare,       // leg turn rate share with both legs destroyed (it can still pivot)
    destroyedLegTransfer: d.destroyedLegTransfer,   // damage to a destroyed leg goes to the core at this share
    hitWeights: d.hitWeights,                   // damage split over parts (splash / unknown zone)
  };
}

function prepareTargetKind(id, k, weapons, shapes) {
  const shape = shapes[k.shape];
  if (!shape) throw new Error(`balance: target "${id}" has unknown shape "${k.shape}"`);
  // bounding radius around the target centre on the ground (broad phase of hit tests)
  let bound = shape.radius;
  for (const z of shape.zones) {
    const [x0, , z0, x1, , z1] = z.box;
    bound = Math.max(bound, Math.hypot(Math.max(Math.abs(x0), Math.abs(x1)), Math.max(Math.abs(z0), Math.abs(z1))));
  }
  return {
    id,
    shapeId: k.shape,
    shape,
    bound,
    respawn: k.respawn,
    speed: k.speed ?? 0,
    weapon: k.weapon ? (weapons[k.weapon] ?? prepareWeapon(k.weapon, null)) : null,
    turnRate: (k.turnRateDeg ?? 0) * DEG_TO_RAD,
    range: k.range ?? 0,
    aimTolerance: (k.aimToleranceDeg ?? 0) * DEG_TO_RAD,
    firstShotDelay: k.firstShotDelay ?? 0,
    zoneHp: shape.zones.map((z) => {
      const hp = k.hp?.[z.id];
      if (!(hp > 0)) throw new Error(`balance: target "${id}" has no HP for zone "${z.id}"`);
      return hp;
    }),
  };
}

/** Team ids (projectiles never hit their own team; TEAM.NONE casts hit the static world only) */
export const TEAM = Object.freeze({ NONE: -1, PLAYER: 0, HOSTILE: 1 });

/**
 * @param {object} balance  parsed data/balance.json
 * @param {object} a        parsed data/arenas/<id>.json (layout)
 * @param {object} match    resolved match (match.js resolveMatch): mode, mechs, enemies, difficulty, targets...
 * @param {object} rules    { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI }
 * @returns prepared world: { mechs (definitions), damage, heat, weapons, targetKinds, difficulty,
 *   arena: { half, wallHeight, obstacles, walls, start, spawns (targets), mechSpawns } }
 */
export function buildWorld(balance, a, match, rules) {
  const weapons = {};
  for (const [id, w] of Object.entries(balance.weapons)) weapons[id] = prepareWeapon(id, w);
  const targetKinds = {};
  for (const [id, k] of Object.entries(balance.targets)) targetKinds[id] = prepareTargetKind(id, k, weapons, rules.targets);
  const damage = prepareDamage(balance.damage);
  const mechs = {};
  for (const [id, m] of Object.entries(balance.mechs)) mechs[id] = prepareMech(id, m, weapons, rules.mech, damage);
  const mechDef = (id) => {
    if (!mechs[id]) throw new Error(`balance: unknown mech "${id}"`);
    return mechs[id];
  };
  const difficulty = match.difficulty
    ? prepareDifficulty(match.difficulty, balance.ai?.difficulty?.[match.difficulty]) : null;   // null = no AI brains (balance without ai levels)

  const half = a.size / 2;
  const obstacles = a.obstacles.map((o) => ({
    minX: o.x - o.w / 2, maxX: o.x + o.w / 2,
    minZ: o.z - o.d / 2, maxZ: o.z + o.d / 2,
    minY: 0, maxY: o.h,
  }));
  // boundary walls as four boxes just outside the playable square (projectile hits; the mech is clamped instead)
  const t = rules.sim.wallThickness;
  const h = a.wallHeight;
  const walls = [
    { minX: -half - t, maxX: half + t, minZ: -half - t, maxZ: -half, minY: 0, maxY: h },
    { minX: -half - t, maxX: half + t, minZ: half, maxZ: half + t, minY: 0, maxY: h },
    { minX: -half - t, maxX: -half, minZ: -half, maxZ: half, minY: 0, maxY: h },
    { minX: half, maxX: half + t, minZ: -half, maxZ: half, minY: 0, maxY: h },
  ];
  const spawns = (match.targets && a.targets ? a.targets : []).map((s) => {
    const kind = targetKinds[s.kind];
    if (!kind) throw new Error(`balance: arena target of unknown kind "${s.kind}"`);
    const path = s.path ? s.path.flat() : null;
    return {
      kind,
      team: TEAM.HOSTILE,
      x: path ? path[0] : s.x,
      z: path ? path[1] : s.z,
      yaw: (s.yawDeg ?? 0) * DEG_TO_RAD,
      path,                          // flat [x0, z0, x1, z1, ...] or null
    };
  });
  const start = { x: a.playerStart.x, z: a.playerStart.z, yaw: (a.playerStart.yawDeg ?? 0) * DEG_TO_RAD };
  // mech 0 = the local player; enemies from the arena's enemy spawns (as many as the match asks, at most the spawns)
  const mechSpawns = [{ def: mechDef(match.playerMech), team: TEAM.PLAYER, ...start, ai: false }];
  const enemySpawns = a.enemySpawns ?? [];
  const enemies = Math.min(match.enemies, enemySpawns.length);
  for (let i = 0; i < enemies; i++) {
    const s = enemySpawns[i];
    mechSpawns.push({ def: mechDef(match.enemyMech), team: TEAM.HOSTILE, x: s.x, z: s.z,
      yaw: (s.yawDeg ?? 0) * DEG_TO_RAD, ai: true });
  }
  return {
    mechs,
    damage,
    heat: { ...balance.heat },
    weapons,
    targetKinds,
    difficulty,
    arena: {
      id: a.id,
      half,
      wallHeight: h,
      obstacles,
      walls,
      start,
      spawns,
      mechSpawns,
    },
  };
}
