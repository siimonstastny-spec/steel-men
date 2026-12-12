// STEEL MEN: Crew - intro flyover of the map before the Defense round (block C79). Only the view: the simulation knows
// nothing of it (the network match runs on meanwhile, each player flies / skips on their own).
//
// GENERAL BY DESIGN (user 2026-12-11: "the flyover tool must be general, the map is about to change"): no coordinates,
// names or order of any map live here or in the constants. Everything is built at run time from the prepared world:
//   buildMapPoints(world, opts)          -> the map's places and the monster paths:
//       portals (opening order: sim.defense.portalOrder; label = the wave it opens in, src/sim/defense.js portalCount),
//       gates / passages (found on the monster paths: the flow field traced from each portal to the building, a gate =
//       a narrowing between blocked cells; no gate list anywhere), last lines (guardPosts without portals), the
//       building (core), the service zone (C60), bunkers (own team: "you come back here", others: enemy) and the paths.
//       A missing datum simply leaves its place out (no bunker, no inner gate, another number of portals).
//   buildIntroRoute(world, points, own, opts) -> the baked camera route: overview + title -> portals -> gates -> last
//       lines -> building -> enemy bunkers -> own bunker (ends above its roof) or the own mech (ends at its eye). Height and
//       distance from the map size, raised (and smoothly ramped) over every obstacle / roof / wall it would cross.
//   sampleIntroRoute(route, t, out)      -> camera position + look point at time t (allocation free)
//   routeHitsObstacle / routeInViewSeconds -> checks for dev/sim-test.js (every map of the mode + a TDM map)
//   new IntroFlyover({ root, route, ... }) -> the runtime: time, skip (any key / click / tap / pad button), title, hint,
//       fade to black at the end. ArenaView.renderIntro draws the camera; MapMarkers.js the highlights and labels.
// Setting (device storage, Settings > Game): introMode / setIntroMode / introWanted(arenaId) / markIntroSeen(arenaId).
// A hand-made `intro` in the map data is not read yet (optional override, see docs/notes/c79-intro-flyover.md).

import { ARENA_INTRO, BOOT_VIEW } from '../config.js';
import { flowDirection, flowDistance, distToBox } from '../sim/defenseWorld.js';
import { portalCount } from '../sim/defense.js';
import { groundAt } from '../sim/barriers.js';

const EPS = 1e-6;
const DEG = Math.PI / 180;
const LETTER_A = 65;
const OPACITY_STEPS = 50;   // DOM opacity written in these steps (no string per frame)

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** Place kinds (MapMarkers label colours: ARENA_INTRO.labels.colors[kind]) */
export const INTRO_KIND = Object.freeze({
  PORTAL: 'portal', GATE: 'gate', LAST_LINE: 'lastLine', CORE: 'core', SERVICE: 'service', BUNKER: 'bunker',
  ENEMY_BUNKER: 'enemyBunker',
});

// ------------------------------------------------------------------------------------------------ setting

function storage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

/** The flyover setting: 'always' | 'first' | 'never' (ARENA_INTRO.modes; device storage, default always) */
export function introMode(cfg = ARENA_INTRO) {
  const v = storage()?.getItem(cfg.storageKey);
  return cfg.modes.includes(v) ? v : cfg.defaultMode;
}

export function setIntroMode(mode, cfg = ARENA_INTRO) {
  if (!cfg.modes.includes(mode)) return;
  try { storage()?.setItem(cfg.storageKey, mode); } catch { /* storage full / blocked: the default stays */ }
}

function seenList(cfg) {
  try {
    const list = JSON.parse(storage()?.getItem(cfg.seenKey) ?? '[]');
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string') : [];
  } catch { return []; }
}

/** The intro has been flown on this arena on this device */
export const introSeen = (arenaId, cfg = ARENA_INTRO) => seenList(cfg).includes(arenaId);

export function markIntroSeen(arenaId, cfg = ARENA_INTRO) {
  if (typeof arenaId !== 'string') return;
  const list = seenList(cfg);
  if (list.includes(arenaId)) return;
  list.push(arenaId);
  try { storage()?.setItem(cfg.seenKey, JSON.stringify(list)); } catch { /* ignore */ }
}

/** The setting wants the flyover on this arena now */
export function introWanted(arenaId, cfg = ARENA_INTRO) {
  const m = introMode(cfg);
  return m === 'always' || (m === 'first' && !introSeen(arenaId, cfg));
}

// ------------------------------------------------------------------------------------------------ map places

/** Every box the camera must keep clear of: obstacles (buildings, the building, bunker walls), map walls, roofs */
export function introBoxes(world) {
  const a = world.arena;
  const out = [];
  for (const b of a.obstacles) out.push(b);
  for (const b of a.walls) if (!(b.minY > 0)) out.push(b);   // a ceiling slab (indoor map) is not flown over
  for (const b of a.roofs ?? []) out.push(b);
  return out;
}

/** Flow field cell at (x, z) blocked (outside the grid = blocked) */
function blockedAt(flow, x, z) {
  const c = Math.floor((x - flow.origin) / flow.cell);
  const r = Math.floor((z - flow.origin) / flow.cell);
  if (c < 0 || r < 0 || c >= flow.cols || r >= flow.cols) return true;
  return flow.blocked[r * flow.cols + c] !== 0;
}

/** m along (nx, nz) from (x, z) to the first blocked cell, Infinity = none within probe */
function sideDistance(flow, x, z, nx, nz, probe, step) {
  for (let d = step; d <= probe; d += step) if (blockedAt(flow, x + nx * d, z + nz * d)) return d;
  return Infinity;
}

/** Monster path from (x, z) along the flow field to the building: Float32Array [x0, z0, x1, z1, ...] */
export function tracePath(def, x, z, P = ARENA_INTRO.paths) {
  const flow = def.flow;
  const dir = { x: 0, z: 0 };
  const pts = [];
  for (let s = 0; s < P.maxSteps; s++) {
    pts.push(x, z);
    if (distToBox(x, z, def.core) <= P.coreReach) break;
    flowDirection(flow, x, z, dir);
    x += dir.x * P.step;
    z += dir.z * P.step;
  }
  return Float32Array.from(pts);
}

/** Passages of one path: [{ x, z, width, along }] - narrowings between blocked cells (see ARENA_INTRO.paths) */
function findPassages(def, path, size, P) {
  const flow = def.flow;
  const n = path.length / 2;
  const probe = clamp(size * P.probeShare, P.minProbe, P.maxProbe);
  const maxW = clamp(size * P.gateMaxWidthShare, P.minGateWidth, P.maxGateWidth);
  const total = (n - 1) * P.step;
  const width = new Float64Array(n).fill(Infinity);
  for (let k = 1; k < n - 1; k++) {
    let dx = path[2 * k + 2] - path[2 * k - 2], dz = path[2 * k + 3] - path[2 * k - 1];
    const l = Math.hypot(dx, dz);
    if (l < EPS) continue;
    dx /= l; dz /= l;
    const x = path[2 * k], z = path[2 * k + 1];
    const left = sideDistance(flow, x, z, -dz, dx, probe, P.probeStep);
    const right = sideDistance(flow, x, z, dz, -dx, probe, P.probeStep);
    width[k] = left + right;
  }
  const ctx = Math.max(1, Math.round(P.contextM / P.step));
  const out = [];
  let best = -1;
  const flush = () => {
    if (best >= 0) out.push({ x: path[2 * best], z: path[2 * best + 1], width: width[best], along: best * P.step });
    best = -1;
  };
  for (let k = 1; k < n - 1; k++) {
    const along = k * P.step;
    let cand = Number.isFinite(width[k]) && width[k] <= maxW && along >= P.endSkipM && total - along >= P.endSkipM;
    if (cand) {
      let wide = 0;
      for (let j = Math.max(0, k - ctx); j <= Math.min(n - 1, k + ctx); j++) if (width[j] > wide) wide = width[j];
      cand = width[k] <= P.narrowRatio * wide;
    }
    if (cand) { if (best < 0 || width[k] < width[best]) best = k; } else flush();
  }
  flush();
  return out;
}

/** Wave in which the portal at opening position j opens with `mechs` defenders (0 = never within maxWaveSearch) */
function openWave(def, j, mechs, max) {
  for (let w = 1; w <= max; w++) if (portalCount(def, w, mechs) > j) return w;
  return 0;
}

/** Top of the roofs / obstacles over (x, z) above height y (-Infinity = open sky) */
function coverTop(boxes, x, z, y) {
  let top = -Infinity;
  for (const b of boxes) {
    if (b.minY > y && x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && b.maxY > top) top = b.maxY;
  }
  return top;
}

/**
 * The map's places for the flyover, highlights and labels, from the prepared world (sim.world).
 * opts: { portalOrder: sim.defense.portalOrder (null = data order), mechs: defenders (portal opening waves), team: own
 * team (bunkers), cfg }. Returns { size, points: [{ kind, x, y, z, ground, focus, key, params, stop }], paths, gates }.
 * point.y = the label's anchor; focus = the camera stops there; key / params = the label's i18n text.
 */
export function buildMapPoints(world, { portalOrder = null, mechs = 1, team = 0, cfg = ARENA_INTRO } = {}) {
  const P = cfg.paths;
  const L = cfg.labels;
  const arena = world.arena;
  const size = arena.half * 2;
  const def = world.defense;
  const points = [];
  const paths = [];
  const gates = [];
  const ground = (x, z) => groundAt(arena, x, z);
  const add = (kind, x, z, y, focus, key, params = null) => {
    const p = { kind, x, z, ground: ground(x, z), y, focus, key, params, stop: focus };
    points.push(p);
    return p;
  };
  if (def) {
    const order = Array.isArray(portalOrder) && portalOrder.length === def.portals.length
      ? portalOrder : def.portals.map((p, i) => i);
    // [C79 QA] "opens first" only when wave 1 opens a single portal (e.g. the ring arena opens all of them at once)
    const atStart = portalCount(def, 1, mechs);
    for (let j = 0; j < order.length; j++) {
      const p = def.portals[order[j]];
      const w = openWave(def, j, mechs, P.maxWaveSearch);
      const n = j + 1;
      const key = w === 1 ? (atStart === 1 ? 'intro.portal.first' : 'intro.portal.start') : w > 1 ? 'intro.portal.wave' : 'intro.portal';
      const pt = add(INTRO_KIND.PORTAL, p.x, p.z, ground(p.x, p.z) + p.radius * L.portalRadiusLift + L.liftM, true, key, { n, wave: w });
      pt.portal = order[j];
      pt.radius = p.radius;
      const path = tracePath(def, p.x, p.z, P);
      paths.push(path);
      // gates: passages of every path, merged across paths (letters below, outer gates first)
      for (const g of findPassages(def, path, size, P)) {
        let hit = null;
        for (const e of gates) if (Math.hypot(e.x - g.x, e.z - g.z) <= P.clusterM) { hit = e; break; }
        if (hit) { if (!hit.portals.includes(order[j])) hit.portals.push(order[j]); continue; }
        if (gates.length >= P.maxGates) continue;
        gates.push({ x: g.x, z: g.z, width: g.width, flow: flowDistance(def.flow, g.x, g.z), portals: [order[j]] });
      }
    }
    // last lines: guard posts that guard no portal's way (the fallback when the monsters got through)
    const last = [];
    for (const g of def.guardPosts ?? []) {
      if (g.portals.length === 0) last.push(add(INTRO_KIND.LAST_LINE, g.x, g.z, ground(g.x, g.z) + L.liftM, true, 'intro.lastLine'));
    }
    // gates outer first (the longer way to the building), a gate at a last line keeps its label but no own stop
    gates.sort((a, b) => b.flow - a.flow);
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      const near = last.some((p) => Math.hypot(p.x - g.x, p.z - g.z) <= P.mergeLastLineM);
      g.point = add(INTRO_KIND.GATE, g.x, g.z, ground(g.x, g.z) + L.liftM, !near, 'intro.gate',
        { id: String.fromCharCode(LETTER_A + i) });
    }
    const core = def.core;   // (the camera's stop order is STOP_RANK in buildIntroRoute, not the order of points)
    // [C79 QA] core.h is the height of the building's whole box (the area), not of its tower: the label hangs lower
    add(INTRO_KIND.CORE, core.x, core.z, ground(core.x, core.z) + core.h * L.coreHeightShare + L.coreLiftM, true, 'intro.core');
  }
  // bunkers (C67 / C75): the own team's = where the own mech starts / comes back; the others' (team deathmatch) = enemy
  const bunkers = arena.bunkers ?? [];
  const roofs = arena.roofs ?? [];
  for (const b of bunkers) {
    if (!b) continue;
    let top = ground(b.x, b.z);
    for (const r of roofs) {   // the bunker's own roof slab (over its centre)
      if (r.team === b.team && b.x >= r.minX && b.x <= r.maxX && b.z >= r.minZ && b.z <= r.maxZ) top = Math.max(top, r.maxY);
    }
    const own = b.team === team;
    const pt = add(own ? INTRO_KIND.BUNKER : INTRO_KIND.ENEMY_BUNKER, b.x, b.z, top + L.liftM, true,
      own ? 'intro.bunker.own' : 'intro.bunker.enemy');
    pt.roof = top;
  }
  // service zone (C60) round the building: a label only, on the zone's middle towards the own start
  if (def?.service) {
    const core = def.core;
    const own = points.find((p) => p.kind === INTRO_KIND.BUNKER) ?? arena.mechSpawns?.[0] ?? { x: 0, z: 0 };
    let dx = own.x - core.x, dz = own.z - core.z;
    const l = Math.hypot(dx, dz);
    if (l > EPS) { dx /= l; dz /= l; } else { dx = 0; dz = 1; }
    const reach = Math.max(core.w, core.d) / 2 + def.service.radius * L.serviceReachShare;   // half the box + into the zone
    const x = core.x + dx * reach, z = core.z + dz * reach;
    add(INTRO_KIND.SERVICE, x, z, ground(x, z) + L.liftM, false, 'intro.service');
  }
  return { size, points, paths, gates };
}

// ------------------------------------------------------------------------------------------------ route

/** Stop order: portals, gates, last lines, building, enemy bunkers, own bunker (data order inside a kind) */
const STOP_RANK = { portal: 0, gate: 1, lastLine: 2, core: 3, enemyBunker: 4, bunker: 5 };

/**
 * Baked camera route. own = { x, y, z, yaw } the own mech's eye at the start (yaw: 0 = -Z, + = left); opts:
 * { seconds, boxes (introBoxes), cfg }. Returns { seconds, n, pos, look (Float32Array n x 3), stops: [{ t0, t1, point }],
 * endsAtEye, keys }.
 */
export function buildIntroRoute(world, map, own, { seconds = ARENA_INTRO.seconds, boxes = null, cfg = ARENA_INTRO } = {}) {
  const R = cfg.route;
  const W = R.weights;
  const size = map.size;
  const half = world.arena.half;
  const lim = Math.max(0, half - R.edgeMargin);
  const H = clamp(size * R.heightShare, R.minHeight, R.maxHeight);
  const B = clamp(size * R.backShare, R.minBack, R.maxBack);
  const box = boxes ?? introBoxes(world);
  const keys = [];   // { w (time weight from the key before), p: [x, y, z], l: [x, y, z], stop }
  const key = (w, px, py, pz, lx, ly, lz, stop = -1) => {
    keys.push({ w, p: [clamp(px, -lim, lim), py, clamp(pz, -lim, lim)], l: [lx, ly, lz], stop });
  };
  const travel = (x, y, z) => {
    if (keys.length === 0) return 0;
    const q = keys[keys.length - 1].p;
    return (W.travel * Math.hypot(x - q[0], y - q[1], z - q[2])) / Math.max(size, EPS);
  };
  const stopsList = map.points.map((p, i) => ({ p, i })).filter((e) => e.p.focus && STOP_RANK[e.p.kind] !== undefined)
    .sort((a, b) => STOP_RANK[a.p.kind] - STOP_RANK[b.p.kind] || a.i - b.i);
  const ownBunker = stopsList.find((e) => e.p.kind === INTRO_KIND.BUNKER) ?? null;
  const stops = ownBunker ? stopsList.filter((e) => e !== ownBunker) : stopsList;
  // overview: above the map centre, back away from the first stop, looking at the centre
  const first = stops[0]?.p ?? own;
  let ax = -first.x, az = -first.z;
  let al = Math.hypot(ax, az);
  if (al < EPS) { ax = 0; az = 1; al = 1; }
  ax /= al; az /= al;
  const ob = size * R.overviewBackShare, oh = size * R.overviewHeightShare;
  key(0, ax * ob, oh, az * ob, 0, 0, 0);
  const orbit = (px, pz, lx, lz, deg) => {
    const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
    const dx = px - lx, dz = pz - lz;
    return [lx + dx * c - dz * s, lz + dx * s + dz * c];
  };
  const p0 = keys[0].p;
  const o0 = orbit(p0[0], p0[2], 0, 0, R.holdOrbitDeg);
  key(W.overview, o0[0], oh, o0[1], 0, 0, 0);
  // focus stops
  let sign = 1;
  let prevX = 0, prevZ = 0;
  const stopTimes = [];
  const focus = (pt, idx, weight) => {
    const lookY = pt.kind === INTRO_KIND.CORE ? pt.ground + world.defense.core.h * R.coreLookShare : (pt.roof ?? pt.ground) + R.lookHeight;
    let dx = pt.x - prevX, dz = pt.z - prevZ;
    let l = Math.hypot(dx, dz);
    if (l < B * R.nearStopShare) { dx = pt.x; dz = pt.z; l = Math.hypot(dx, dz); }
    if (l < EPS) { dx = 0; dz = 1; l = 1; }
    dx /= l; dz /= l;
    const cx = pt.x - dx * B, cz = pt.z - dz * B, cy = lookY + H;
    key(travel(cx, cy, cz), cx, cy, cz, pt.x, lookY, pt.z, idx);
    const o = orbit(cx, cz, pt.x, pt.z, sign * R.holdOrbitDeg);
    key(weight, o[0], cy, o[1], pt.x, lookY, pt.z, idx);
    stopTimes.push({ k0: keys.length - 2, k1: keys.length - 1, point: idx });
    sign = -sign;
    prevX = pt.x; prevZ = pt.z;
  };
  for (const e of stops) focus(e.p, e.i, W[e.p.kind] ?? W.portal);
  // the end: the own bunker (above its roof: the cockpit then rides up its lift), else the own mech (covered: above the
  // cover; open sky: down to its eye)
  let endsAtEye = false;
  if (ownBunker) {
    focus(ownBunker.p, ownBunker.i, W.bunker);
    const pt = ownBunker.p;
    const k = keys[keys.length - 1];
    const ex = lerp(pt.x, k.p[0], R.roofEndShare), ez = lerp(pt.z, k.p[2], R.roofEndShare);
    const ey = (pt.roof ?? pt.ground) + R.finalAbove;
    key(W.own * R.finalHoldShare + travel(ex, ey, ez), ex, ey, ez, pt.x, pt.ground, pt.z, ownBunker.i);
  } else {
    const fx = -Math.sin(own.yaw), fz = -Math.cos(own.yaw);
    const top = coverTop(box, own.x, own.z, own.y);
    if (top > -Infinity) {
      const ey = top + R.finalAbove;
      key(W.own + travel(own.x - fx * B, ey + H, own.z - fz * B), own.x - fx * B, ey + H, own.z - fz * B, own.x, own.y, own.z);
      const cb = B * R.coverEndBackShare;
      key(W.own * R.finalHoldShare, own.x - fx * cb, ey, own.z - fz * cb, own.x, own.y, own.z);
    } else {
      const bx = own.x - fx * R.finalBack, bz = own.z - fz * R.finalBack, by = own.y + R.finalHeight;
      const la = R.finalLookAhead;
      const lh = la * R.eyeLookShare;
      key(W.own + travel(bx, by, bz), bx, by, bz, own.x + fx * lh, own.y, own.z + fz * lh);
      key(W.own * R.finalHoldShare, own.x, own.y, own.z, own.x + fx * la, own.y, own.z + fz * la);
      endsAtEye = true;
    }
  }
  // times: weights normalised to the flight length
  let sum = 0;
  for (const k of keys) sum += k.w;
  const scale = sum > EPS ? seconds / sum : 0;
  let acc = 0;
  for (const k of keys) { acc += k.w * scale; k.t = acc; }
  keys[keys.length - 1].t = seconds;
  // bake (Catmull-Rom through the keys, by time)
  const n = Math.max(2, Math.ceil(seconds * cfg.bakeHz) + 1);
  const pos = new Float32Array(n * 3);
  const look = new Float32Array(n * 3);
  let seg = 0;
  for (let s = 0; s < n; s++) {
    const t = (s / (n - 1)) * seconds;
    while (seg < keys.length - 2 && keys[seg + 1].t <= t) seg++;
    const k0 = keys[Math.max(0, seg - 1)], k1 = keys[seg], k2 = keys[Math.min(keys.length - 1, seg + 1)];
    const k3 = keys[Math.min(keys.length - 1, seg + 2)];
    const span = k2.t - k1.t;
    const u = span > EPS ? clamp((t - k1.t) / span, 0, 1) : 1;
    for (let c = 0; c < 3; c++) {
      pos[s * 3 + c] = catmull(k0.p[c], k1.p[c], k2.p[c], k3.p[c], u);
      look[s * 3 + c] = catmull(k0.l[c], k1.l[c], k2.l[c], k3.l[c], u);
    }
    pos[s * 3] = clamp(pos[s * 3], -lim, lim);
    pos[s * 3 + 2] = clamp(pos[s * 3 + 2], -lim, lim);
  }
  raiseOverBoxes(pos, n, box, R, endsAtEye);
  const stopsOut = stopTimes.map((e) => ({ t0: keys[e.k0].t - keys[e.k0].w * scale, t1: keys[e.k1].t, point: e.point }));
  return { seconds, n, pos, look, stops: stopsOut, endsAtEye, keys: keys.length };
}

function catmull(p0, p1, p2, p3, u) {
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

/**
 * Lifts the route over every box it would cross (grown by clearMargin), ramped by climbSlope both ways so it never jumps.
 * A box above the camera's own height (a roof the camera flies under) does not count. The last sample stays when the
 * route ends at the own eye (in the open).
 */
function raiseOverBoxes(pos, n, boxes, R, keepLast) {
  const m = R.clearMargin;
  const need = new Float32Array(n);
  for (let s = 0; s < n; s++) {
    const x = pos[s * 3], y = pos[s * 3 + 1], z = pos[s * 3 + 2];
    let req = -Infinity;
    for (const b of boxes) {
      if (x < b.minX - m || x > b.maxX + m || z < b.minZ - m || z > b.maxZ + m) continue;
      if (b.minY > y + m) continue;
      if (b.maxY + m > req) req = b.maxY + m;
    }
    need[s] = req;
  }
  const dist = (a, b) => Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 2] - pos[b * 3 + 2]);
  for (let s = 1; s < n; s++) need[s] = Math.max(need[s], need[s - 1] - R.climbSlope * dist(s - 1, s));
  for (let s = n - 2; s >= 0; s--) need[s] = Math.max(need[s], need[s + 1] - R.climbSlope * dist(s, s + 1));
  const last = keepLast ? n - 1 : n;
  for (let s = 0; s < last; s++) if (pos[s * 3 + 1] < need[s]) pos[s * 3 + 1] = need[s];
}

/** Camera at time t (clamped to the route) into out { px, py, pz, lx, ly, lz } */
export function sampleIntroRoute(route, t, out) {
  const n = route.n;
  const f = clamp(route.seconds > 0 ? t / route.seconds : 1, 0, 1) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const u = f - i;
  const p = route.pos, l = route.look;
  const a = i * 3, b = a + 3;
  out.px = lerp(p[a], p[b], u); out.py = lerp(p[a + 1], p[b + 1], u); out.pz = lerp(p[a + 2], p[b + 2], u);
  out.lx = lerp(l[a], l[b], u); out.ly = lerp(l[a + 1], l[b + 1], u); out.lz = lerp(l[a + 2], l[b + 2], u);
  return out;
}

/** Index of the map point the camera stops at around time t (-1 = travelling) */
export function introStopAt(route, t) {
  for (const s of route.stops) if (t >= s.t0 && t <= s.t1) return s.point;
  return -1;
}

// ------------------------------------------------------------------------------------------------ checks (tests)

/** Segment p0 -> p1 crosses box b (slab test) */
function segmentHitsBox(x0, y0, z0, x1, y1, z1, b) {
  let t0 = 0, t1 = 1;
  const d = [x1 - x0, y1 - y0, z1 - z0], o = [x0, y0, z0];
  const mn = [b.minX, b.minY, b.minZ], mx = [b.maxX, b.maxY, b.maxZ];
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < EPS) { if (o[a] < mn[a] || o[a] > mx[a]) return false; continue; }
    let ta = (mn[a] - o[a]) / d[a], tb = (mx[a] - o[a]) / d[a];
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  return true;
}

/** First baked segment that runs through a box (-1 = none) - the route never flies through a building */
export function routeHitsObstacle(route, boxes) {
  const p = route.pos;
  for (let s = 0; s < route.n - 1; s++) {
    const a = s * 3, b = a + 3;
    for (const bx of boxes) if (segmentHitsBox(p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], bx)) return s;
  }
  return -1;
}

/**
 * Seconds the point (x, y, z) is in the picture (inside share x the half field of view both ways; no occlusion), for a
 * camera with vertical field of view fovDeg and aspect (width / height)
 */
export function routeInViewSeconds(route, x, y, z, fovDeg, aspect, share = ARENA_INTRO.inViewShare) {
  const tanV = Math.tan((fovDeg * DEG) / 2) * share;
  const tanH = tanV * aspect;
  const p = route.pos, l = route.look;
  let count = 0;
  for (let s = 0; s < route.n; s++) {
    const a = s * 3;
    let fx = l[a] - p[a], fy = l[a + 1] - p[a + 1], fz = l[a + 2] - p[a + 2];
    const fl = Math.hypot(fx, fy, fz);
    if (fl < EPS) continue;
    fx /= fl; fy /= fl; fz /= fl;
    // right = forward x up(0, 1, 0), up' = right x forward
    let rx = -fz, rz = fx;
    const rl = Math.hypot(rx, rz);
    if (rl < EPS) continue;
    rx /= rl; rz /= rl;
    const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
    const vx = x - p[a], vy = y - p[a + 1], vz = z - p[a + 2];
    const depth = vx * fx + vy * fy + vz * fz;
    if (depth <= EPS) continue;
    const h = (vx * rx + vz * rz) / depth;
    const v = (vx * ux + vy * uy + vz * uz) / depth;
    if (Math.abs(h) <= tanH && Math.abs(v) <= tanV) count++;
  }
  return (count * route.seconds) / Math.max(1, route.n - 1);
}

// ------------------------------------------------------------------------------------------------ runtime

const CSS = `
.smc-intro-on .smb-root { display: none !important; }
.smc-intro { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.smc-intro-title { position: absolute; left: 50%; top: 16%; transform: translateX(-50%); text-align: center; white-space: nowrap; }
.smc-intro-hint { position: absolute; left: 50%; bottom: 6%; transform: translateX(-50%); white-space: nowrap; opacity: 0.8; }
.smc-intro-fade { position: absolute; inset: 0; background: #000; opacity: 0; }
`;

/**
 * The flyover while it plays: time, skip, title, skip hint and the fade. Arena creates it (setting wants it, Defense),
 * start()s it once the boot sequence is READY (everything loaded, the shutter held), feeds update(dt) every frame and
 * asks ArenaView.renderIntro(dt, alpha, this) to draw; `done` = the cockpit may take over (dispose()).
 */
export class IntroFlyover {
  /**
   * @param {object} o
   * @param {HTMLElement} o.root   arena root (the layer goes in; class smc-intro-on hides the boot overlay meanwhile)
   * @param {object} o.route       buildIntroRoute result
   * @param {string} o.title       map name
   * @param {string} o.sub         mode name
   * @param {string} o.hint        skip hint
   */
  constructor({ root, route, title = '', sub = '', hint = '', cfg = ARENA_INTRO }) {
    this.root = root;
    this.route = route;
    this.cfg = cfg;
    this.time = 0;
    this.started = false;
    this.done = false;
    this.skipAt = -1;
    this.padHeld = true;     // a pad button held when the flight starts does not skip it
    const L = cfg.labels;
    const layer = document.createElement('div');
    layer.className = 'smc-intro';
    layer.style.zIndex = String(BOOT_VIEW.zIndex + cfg.zIndexOffset);
    layer.style.display = 'none';
    const style = document.createElement('style');
    style.textContent = CSS;
    layer.appendChild(style);
    const titleBox = document.createElement('div');
    titleBox.className = 'smc-intro-title';
    titleBox.style.textShadow = L.textShadow;
    titleBox.style.color = L.textColor;
    const main = document.createElement('div');
    main.style.fontSize = `${L.titleFontPx}px`;
    main.style.letterSpacing = '0.08em';
    main.textContent = title;
    const subEl = document.createElement('div');
    subEl.style.fontSize = `${L.subFontPx}px`;
    subEl.style.textTransform = 'uppercase';
    subEl.style.letterSpacing = '0.2em';
    subEl.textContent = sub;
    titleBox.append(main, subEl);
    const hintEl = document.createElement('div');
    hintEl.className = 'smc-intro-hint';
    hintEl.style.fontSize = `${L.hintFontPx}px`;
    hintEl.style.color = L.textColor;
    hintEl.style.textShadow = L.textShadow;
    hintEl.textContent = hint;
    const fade = document.createElement('div');
    fade.className = 'smc-intro-fade';
    layer.append(titleBox, hintEl, fade);
    root.appendChild(layer);
    this.layer = layer;
    this.titleEl = titleBox;
    this.fadeEl = fade;
    this.titleOpacity = -1;
    this.fadeOpacity = -1;
    this.onKey = (e) => { if (!e.repeat) this.skip(); };
    this.onPointer = () => { this.skip(); };
  }

  /** The flight starts now (boot READY, shutter held) */
  start() {
    if (this.started || this.done) return;
    this.started = true;
    this.layer.style.display = '';
    this.root.classList.add('smc-intro-on');
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('pointerdown', this.onPointer, true);
  }

  /** Playing (started, not done) */
  get active() { return this.started && !this.done; }

  /** Any key / click / tap / pad button: straight to the fade and the cockpit */
  skip() {
    if (!this.active || this.skipAt >= 0) return;
    this.skipAt = this.time;
  }

  /** Advances the flight; polls the pad for a skip */
  update(dt) {
    if (!this.active) return;
    this.time += Math.max(0, dt);
    this.#pollPad();
    const c = this.cfg;
    const end = this.route.seconds;
    let fade, over;
    if (this.skipAt >= 0) {
      fade = clamp((this.time - this.skipAt) / c.skipFadeSeconds, 0, 1);
      over = this.time >= this.skipAt + c.skipFadeSeconds + c.blackSeconds;
    } else {
      fade = c.fadeSeconds > 0 ? clamp((this.time - (end - c.fadeSeconds)) / c.fadeSeconds, 0, 1) : (this.time >= end ? 1 : 0);
      over = this.time >= end + c.blackSeconds;
    }
    const title = clamp((c.titleSeconds - this.time) / c.fadeSeconds, 0, 1);
    this.#opacity('titleEl', 'titleOpacity', title);
    this.#opacity('fadeEl', 'fadeOpacity', fade);
    if (over) this.done = true;
  }

  #opacity(el, field, v) {
    const q = Math.round(v * OPACITY_STEPS);
    if (q === this[field]) return;
    this[field] = q;
    this[el].style.opacity = String(q / OPACITY_STEPS);
  }

  #pollPad() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    let any = false;
    for (let i = 0; i < pads.length && !any; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      for (let b = 0; b < p.buttons.length; b++) if (p.buttons[b].pressed) { any = true; break; }
    }
    if (any && !this.padHeld) this.skip();
    this.padHeld = any;
  }

  /** Camera of this frame into out { px, py, pz, lx, ly, lz } */
  sample(out) { return sampleIntroRoute(this.route, Math.min(this.time, this.route.seconds), out); }

  /** Map point the camera stops at now (-1 = none): its label is shown further away */
  get stopPoint() { return introStopAt(this.route, this.time); }

  dispose() {
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('pointerdown', this.onPointer, true);
    this.root.classList.remove('smc-intro-on');
    this.layer.remove();
    this.done = true;
  }
}
