// Steel Men – [K3b] NAV: scenario entities and gates change passability (MECHANICS-MATRIX NAV / GATE, docs/notes/k3b-w1.md).
// Works on the wall overrides of GameMap (setWallOverride / blockArea): the NavGrid rasterizes its sources per query, so a
// change only re-cuts the affected wall boxes once; NavGrid.refresh() (World.update) bumps `version` and units re-plan.
//   entities.json `nav`: 'open'  – destroyed: its rect becomes passable (walls under it gone: nav, LOS, look)
//                        'close' – destroyed: the rect grown by `navGrow` cells is blocked (`navRift`: hover / air pass;
//                                  `debris.height` > 0: low rubble drawn); walls under it come back
//                        'keep'  – destroyed: walls under it come back, nothing else
//                        missing – 'open' on a wall marker (substrate `B`, DESIGN 2.2), else 'keep'
// Gate state = scenario flag `gate:<markerId>` (hashed, O(1) for `gateOpen`); set by the `gate` action and when an entity
// on that marker is destroyed with nav 'open'.
import { MAPS } from '../../../config.js';

export const NAV_OPEN = 'open';
export const NAV_CLOSE = 'close';
export const NAV_KEEP = 'keep';

/** Flag of a gate marker (`gateOpen`, `gate` action) */
export const gateFlag = (markerId) => `gate:${markerId}`;

/** Marker id whose rect is exactly the entity box (cells c0..r1, MissionSetup.markerBox), or null */
export function markerIdOf(map, box) {
  if (!map?.markers?.length || !box || !Number.isFinite(box.c0)) return null;
  for (const m of map.markers) {
    const r = map.markerRect(m);
    if (r && r.c0 === box.c0 && r.r0 === box.r0 && r.c1 === box.c1 && r.r1 === box.r1) return m.id;
  }
  return null;
}

/** Destruction effect of an entity on passability (entities.json `nav`) */
export function navModeOf(entity) {
  const v = entity?.def?.nav;
  if (v === NAV_OPEN || v === NAV_CLOSE || v === NAV_KEEP) return v;
  return entity?.onWall ? NAV_OPEN : NAV_KEEP;
}

/** World rect grown by n map cells, clamped to the map */
function grown(map, rect, n) {
  const cell = map.ascii?.cellSize ?? MAPS.ascii.cellSize;
  const d = Math.max(0, Number(n) || 0) * cell;
  const h = map.half ?? Infinity;
  return {
    x0: Math.max(-h, rect.x0 - d), z0: Math.max(-h, rect.z0 - d),
    x1: Math.min(h, rect.x1 + d), z1: Math.min(h, rect.z1 + d),
  };
}

/**
 * An entity was placed on wall cells: the walls under it stop LOS / wall lines (the entity is the target) and are not
 * drawn (the entity block stands there); pathfinding keeps them blocked until the entity goes.
 */
export function entityPlacedOnWall(map, rect) {
  map?.setWallOverride?.(rect, { los: true, visual: true });
}

/** ScenarioEntity.destroy (inside the tick): applies `nav` of the destroyed entity */
export function applyEntityNav(entity) {
  const world = entity.world;
  const map = world?.map;
  const rect = entity.scnRect;
  if (!map?.setWallOverride || !rect) return;
  const mode = navModeOf(entity);
  if (mode === NAV_OPEN || entity.gateOpen) { // an opened gate stays open when destroyed
    map.setWallOverride(rect, { nav: true, los: true, visual: true });
    if (entity.markerId && world.scenario?.setFlag && !world.scenario.disposed) world.scenario.setFlag(gateFlag(entity.markerId), true);
    return;
  }
  if (entity.onWall) map.setWallOverride(rect, { los: false, visual: false }); // the walls are back in sight
  if (mode === NAV_CLOSE) {
    const def = entity.def;
    map.blockArea(grown(map, rect, def.navGrow), { rift: def.navRift === true, height: def.debris?.height ?? 0 });
  }
}

/** Live scenario entity standing on marker `markerId` (placed there), or null */
function entityOn(world, markerId) {
  for (const s of world.structures) if (s.isEntity && !s.dead && s.markerId === markerId) return s;
  return null;
}

/**
 * Opens / closes the gate on a marker (action `gate`): wall cells ↔ passable. A live entity on the marker stops / starts
 * blocking (ScenarioEntity.setGateOpen); without one the walls come back in full when closed. Units standing in the
 * closed cells step out (NavGrid: a unit pressed into an obstacle walks to the nearest free cell).
 * @returns {boolean} false when the marker is not on the map
 */
export function setGate(sc, markerId, open) {
  const map = sc.world.map;
  const marker = map?.marker?.(markerId);
  const rect = marker ? map.markerRect(marker) : null;
  if (!rect || !map.setWallOverride) return false;
  const ent = entityOn(sc.world, markerId);
  if (open) map.setWallOverride(rect, { nav: true, los: true, visual: true });
  else map.setWallOverride(rect, ent?.onWall ? { nav: false } : { nav: false, los: false, visual: false });
  ent?.setGateOpen?.(open);
  sc.setFlag(gateFlag(markerId), open);
  return true;
}
