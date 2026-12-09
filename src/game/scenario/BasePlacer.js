// Steel Men – automatic base layout for scenario placement (DESIGN 2.2 `place: { base, structures }`).
//   layoutBase(rect, structureIds, race, footprintOf) → [{ id, x, z, yaw, overflow? }] in input order
// Pure and deterministic (no randomness, no world access): the same rect + ids + footprints give the same layout on
// every client. First-fit over a grid of candidate centres sorted by distance from the rect centre (a compact base),
// biggest buildings first; every building keeps SCENARIO.baseGap free around it (passages). A rect with `yaw` (the
// square around a start, MissionSetup.startBox) keeps a clear square in its middle for the units placed at the start
// (rect.clearHalf, at least SCENARIO.baseClearHalf) and 4 axis roads of SCENARIO.baseRoadHalf leading out of it, wide
// enough for the biggest unit, plus free squares rect.pockets [{ x, z, half }] (builder / miner groups on the roads).
// A building that does not fit is put outside the rect (`overflow: true`).
import { SCENARIO } from '../../config.js';

const QUARTER = Math.PI / 2;
const OVERFLOW_GROW = SCENARIO.baseOverflowGrow; // search area growth (rect sizes per side) for buildings that do not fit

/** Quarter-turn yaw (buildings have axis-aligned footprints) */
const quarterYaw = (yaw) => (Number.isFinite(yaw) ? Math.round(yaw / QUARTER) * QUARTER : 0);

/** Footprint turned sideways by an odd quarter turn */
const sideways = (yaw) => {
  const k = ((Math.round(yaw / QUARTER) % 4) + 4) % 4;
  return k % 2 === 1;
};

const overlaps = (a, b, gap) => Math.abs(a.x - b.x) < a.hx + b.hx + gap && Math.abs(a.z - b.z) < a.hz + b.hz + gap;

/**
 * Candidate centres of a box with half sizes (hx, hz) inside the area (margin kept from its edges), nearest to
 * (cx, cz) first; ties by z, then x. Empty when the box does not fit.
 */
function candidates(area, hx, hz, margin, step, cx, cz) {
  const out = [];
  const x0 = area.x0 + hx + margin;
  const x1 = area.x1 - hx - margin;
  const z0 = area.z0 + hz + margin;
  const z1 = area.z1 - hz - margin;
  if (x0 > x1 || z0 > z1) return out;
  const nx = Math.floor((x1 - x0) / step);
  const nz = Math.floor((z1 - z0) / step);
  // centred grid: the middle candidate lies on the rect centre when it fits
  const ox = x0 + ((x1 - x0) - nx * step) / 2;
  const oz = z0 + ((z1 - z0) - nz * step) / 2;
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) out.push({ x: ox + i * step, z: oz + j * step });
  out.sort((a, b) => ((a.x - cx) ** 2 + (a.z - cz) ** 2) - ((b.x - cx) ** 2 + (b.z - cz) ** 2) || a.z - b.z || a.x - b.x);
  return out;
}

/**
 * Lays out buildings in a rectangle without overlap, with passages between them.
 * @param {{x0:number, z0:number, x1:number, z1:number, yaw?:number}} rect  world box (MissionSetup.markerBox / startBox)
 * @param {string[]} structureIds  stats.json structure ids (duplicates allowed)
 * @param {string} race
 * @param {(id:string, race:string) => ({halfX:number, halfZ:number}|undefined)} footprintOf  yaw-0 footprint (cachedFootprint)
 * @returns {{id:string, x:number, z:number, yaw:number, overflow?:boolean}[]}  in the order of structureIds
 */
export function layoutBase(rect, structureIds, race, footprintOf) {
  const ids = Array.isArray(structureIds) ? structureIds.filter((id) => typeof id === 'string' && id) : [];
  if (!rect || !ids.length) return [];
  const gap = SCENARIO.baseGap;
  const step = SCENARIO.baseScanStep;
  const defHalf = SCENARIO.baseDefaultHalf;
  const area = { x0: Math.min(rect.x0, rect.x1), z0: Math.min(rect.z0, rect.z1), x1: Math.max(rect.x0, rect.x1), z1: Math.max(rect.z0, rect.z1) };
  const cx = (area.x0 + area.x1) / 2;
  const cz = (area.z0 + area.z1) / 2;
  const yaw = quarterYaw(rect.yaw);
  const swap = sideways(yaw);

  const items = ids.map((id, index) => {
    const fp = footprintOf?.(id, race);
    const fx = fp?.halfX > 0 ? fp.halfX : defHalf;
    const fz = fp?.halfZ > 0 ? fp.halfZ : defHalf;
    return { id, index, hx: swap ? fz : fx, hz: swap ? fx : fz, x: cx, z: cz, overflow: false };
  });
  // biggest first (area), ties keep the input order
  const order = [...items].sort((a, b) => (b.hx * b.hz) - (a.hx * a.hz) || a.index - b.index);

  const placed = [];
  const margin = gap / 2;
  const grown = {
    x0: area.x0 - (area.x1 - area.x0) * OVERFLOW_GROW, x1: area.x1 + (area.x1 - area.x0) * OVERFLOW_GROW,
    z0: area.z0 - (area.z1 - area.z0) * OVERFLOW_GROW, z1: area.z1 + (area.z1 - area.z0) * OVERFLOW_GROW,
  };
  if (rect.yaw !== undefined) { // start base: keep the middle free for the units placed at the start …
    const clear = Math.max(SCENARIO.baseClearHalf, Number.isFinite(rect.clearHalf) ? rect.clearHalf : 0);
    placed.push({ x: cx, z: cz, hx: clear, hz: clear });
    // … and 4 roads (2·baseRoadHalf free, the gap included) from the middle out through the whole search area, so
    // buildings never ring the units in (overflow buildings included)
    const road = Math.max(0, SCENARIO.baseRoadHalf - gap);
    placed.push({ x: cx, z: cz, hx: (grown.x1 - grown.x0) / 2, hz: road });
    placed.push({ x: cx, z: cz, hx: road, hz: (grown.z1 - grown.z0) / 2 });
    // group pockets on the roads (builders / miners, MissionSetup.startGroups)
    for (const p of Array.isArray(rect.pockets) ? rect.pockets : []) {
      if (Number.isFinite(p?.x) && Number.isFinite(p?.z) && p.half > 0) placed.push({ x: p.x, z: p.z, hx: p.half, hz: p.half });
    }
  }
  for (const it of order) {
    let spot = null;
    for (const c of candidates(area, it.hx, it.hz, margin, step, cx, cz)) {
      const box = { x: c.x, z: c.z, hx: it.hx, hz: it.hz };
      if (!placed.some((p) => overlaps(box, p, gap))) { spot = c; break; }
    }
    if (!spot) { // outside the rect, as near as possible
      it.overflow = true;
      for (const c of candidates(grown, it.hx, it.hz, 0, step * 2, cx, cz)) {
        const box = { x: c.x, z: c.z, hx: it.hx, hz: it.hz };
        if (!placed.some((p) => overlaps(box, p, gap))) { spot = c; break; }
      }
    }
    if (spot) { it.x = spot.x; it.z = spot.z; }
    placed.push({ x: it.x, z: it.z, hx: it.hx, hz: it.hz });
  }
  return items.map((it) => (it.overflow
    ? { id: it.id, x: it.x, z: it.z, yaw, overflow: true }
    : { id: it.id, x: it.x, z: it.z, yaw }));
}
