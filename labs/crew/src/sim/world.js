// STEEL MEN: Crew - builds the simulation's static world and prepared balance from data (balance.json) and rules
// (ARENA_SIM, MECH_SHAPE, TARGET_SHAPES passed in by the caller). Runs once per ArenaSim (allocation is fine here).
// Degrees from the data become radians; weapon / target references are resolved to objects.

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
  };
}

function prepareMech(m, weapons) {
  return {
    hp: m.hp,
    walkSpeed: m.walkSpeed,
    reverseSpeed: m.reverseSpeed,
    sprintSpeed: m.sprintSpeed,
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
    weapons: m.weapons.map((id) => weapons[id] ?? prepareWeapon(id, null)),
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

/**
 * @param {object} balance  parsed data/balance.json
 * @param {object} rules    { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES }
 * @returns prepared world: { mech, heat, weapons, targetKinds, arena: { half, wallHeight, obstacles, walls, start, spawns } }
 */
export function buildWorld(balance, rules) {
  const weapons = {};
  for (const [id, w] of Object.entries(balance.weapons)) weapons[id] = prepareWeapon(id, w);
  const targetKinds = {};
  for (const [id, k] of Object.entries(balance.targets)) targetKinds[id] = prepareTargetKind(id, k, weapons, rules.targets);

  const a = balance.arena;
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
  const spawns = a.targets.map((s) => {
    const kind = targetKinds[s.kind];
    if (!kind) throw new Error(`balance: arena target of unknown kind "${s.kind}"`);
    const path = s.path ? s.path.flat() : null;
    return {
      kind,
      x: path ? path[0] : s.x,
      z: path ? path[1] : s.z,
      yaw: (s.yawDeg ?? 0) * DEG_TO_RAD,
      path,                          // flat [x0, z0, x1, z1, ...] or null
    };
  });
  return {
    mech: prepareMech(balance.mech, weapons),
    heat: { ...balance.heat },
    weapons,
    targetKinds,
    arena: {
      half,
      wallHeight: h,
      obstacles,
      walls,
      start: { x: a.playerStart.x, z: a.playerStart.z, yaw: (a.playerStart.yawDeg ?? 0) * DEG_TO_RAD },
      spawns,
    },
  };
}
