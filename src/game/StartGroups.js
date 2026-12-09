// Steel Men – start groups: builders and miners start apart from each other and from the army.
// Pure and deterministic (stats.json abilities, map ore deposits, no randomness, no world state):
//   startRole(stats, kind, id)          'builder' | 'miner' | 'army' (vehicle abilities START_GROUPS.*Ability)
//   nearestOre(deposits, p)             nearest ore deposit to a point (listed deposits before the super node), or null
//   oreSide(base, deposits)             skirmish: -1 / 1 = side (START_LAYOUT frame) of the nearest ore, 0 = straight ahead
//   groupAxes(start, deposits)          campaign: world-axis unit vectors { miner, builder } – roads of the start base
import { START_GROUPS, START_LAYOUT } from '../config.js';

/** Group role of a placed / starting unit */
export function startRole(stats, kind, id) {
  if (kind !== 'vehicle') return 'army';
  const abilities = stats?.vehicles?.[id]?.abilities ?? [];
  if (abilities.some((a) => a?.type === START_GROUPS.builderAbility)) return 'builder';
  if (abilities.some((a) => a?.type === START_GROUPS.minerAbility)) return 'miner';
  return 'army';
}

/** Nearest deposit to p; listed deposits win over the (shared, central) super node when there are any */
export function nearestOre(deposits, p) {
  if (!Array.isArray(deposits) || !p) return null;
  let best = null;
  let bestD = Infinity;
  for (const pass of [false, true]) {
    for (const d of deposits) {
      if (Boolean(d?.superNode) !== pass) continue;
      const dd = (d.x - p.x) ** 2 + (d.z - p.z) ** 2;
      if (dd < bestD) { bestD = dd; best = d; }
    }
    if (best) return best;
  }
  return null;
}

/** Side of the nearest ore in the START_LAYOUT frame of a start (forward = base.yaw, side = to the right) */
export function oreSide(base, deposits) {
  const ore = nearestOre(deposits, base);
  if (!ore) return 0;
  const dx = ore.x - base.x;
  const dz = ore.z - base.z;
  const side = -Math.cos(base.yaw) * dx + Math.sin(base.yaw) * dz; // inverse of main.js startOffset
  return Math.abs(side) < START_LAYOUT.oreSideMin ? 0 : Math.sign(side);
}

const AXES = [{ x: 1, z: 0 }, { x: 0, z: 1 }, { x: -1, z: 0 }, { x: 0, z: -1 }];

/** Axis with the largest dot product with (dx, dz); ties keep the AXES order */
function bestAxis(list, dx, dz) {
  let best = list[0];
  let bestDot = -Infinity;
  for (const a of list) {
    const dot = a.x * dx + a.z * dz;
    if (dot > bestDot + 1e-9) { bestDot = dot; best = a; }
  }
  return best;
}

/**
 * World-axis directions of the miner and builder pockets around a start (the start-base roads, BasePlacer):
 * miners towards the nearest ore (else towards the map centre), builders on the perpendicular road nearer to the
 * map centre (the map centre is the origin).
 */
export function groupAxes(start, deposits) {
  const ore = nearestOre(deposits, start);
  const tx = ore ? ore.x - start.x : -start.x;
  const tz = ore ? ore.z - start.z : -start.z;
  const miner = bestAxis(AXES, tx, tz);
  const builder = bestAxis(AXES.filter((a) => a.x * miner.x + a.z * miner.z === 0), -start.x, -start.z);
  return { miner, builder };
}
