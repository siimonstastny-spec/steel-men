// STEEL MEN: Crew - faction sides of a map (block C129, Steelfront): each half of the map looks like the planet of its
// team's voted faction, the collision is the same for every faction. Pure functions (no three.js, no DOM, no randomness):
// MapWorld (view), dev/map-test.html and dev/steelfront-map-test.html share them.
//
// Arena data (data/arenas/steelfront1.json):
//   sides: { divider: 'z=x', defaultFactions: [team 0, team 1] }      side 0 = z > x (team 0), side 1 = its mirror
//   slots: [{ role, x, z, w, d, h, group? }]   fixed collision boxes (mapLayout.js obstaclesFromArena); the model is chosen here
//   backdrop: [{ role, x, z, w, d, detail }]   slots without collision beyond the edge (placements with `piece` pass through)
//   edge: { role, cornerRole?, tiles }          wall tiles / corner blocks of the side culture
//   ground: { base, split: { surface, soft? }, strokes: [{ surface, width, points }], margin }   surface = a role of
//           MAP_SIDES.surfaces (open / lane), resolved per side
// Catalog (data/mapPieces.json): factionPlanets { faction -> planet }, roles { role: { fit, stretch?, maxScale?, pieces:
// { culture: [piece ids] } } }.
//
//   const r = resolveMapSides({ arena, catalog, planets: MAP_PLANETS, settings: MAP_SETTINGS, factions, team, cfg: MAP_SIDES });
//   r.arena   -> a copy of the arena for the view: pieces (+ slot placements { piece, x, z, rot, sx, sy, sz }), backdrop,
//                edge (sides / cornerPieces of the side cultures), ground (surfaces 'a.<name>' / 'b.<name>', split, strokes)
//   r.env     -> map environment like resolveMapEnvironment (look / sky of the player's team planet, both palettes)
//   r.sides   -> { factions, planets, cultures }, r.errors, r.warnings (culture substitutions, over-stretched pieces)
//   validateMapSides(arena, catalog, planets, cfg) -> { errors, warnings } for every faction pair (dev/map-test.html)
import { placementBounds, resolveMapEnvironment } from './mapLayout.js';

/** Dividers of the two halves: side(x, z) -> 0 | 1 (ties = 0), mirror(x, z) -> the point of the other half, line
 *  { a, b, c } with a x + b z + c > 0 on side 1 (normalised: metres from the divider) */
export const MAP_DIVIDERS = Object.freeze({
  'z=x': Object.freeze({
    side: (x, z) => (z >= x ? 0 : 1),
    mirror: (x, z, out) => { out.x = z; out.z = x; return out; },
    line: Object.freeze({ a: Math.SQRT1_2, b: -Math.SQRT1_2, c: 0 }),
  }),
});

/** Surface name prefix of side 0 / 1 in the resolved ground palette */
export const SIDE_PREFIX = Object.freeze(['a.', 'b.']);

const SIDES = 2;
const NEUTRAL = 'neutral';
const _m = { x: 0, z: 0 };

/** Divider of a sided arena (throws on an unknown one) */
export function mapDivider(arena) {
  const d = MAP_DIVIDERS[arena.sides?.divider];
  if (!d) throw new Error(`arena "${arena.id}": unknown sides.divider "${arena.sides?.divider}"`);
  return d;
}

/**
 * Factions, planets and cultures of the two halves. factions = [team 0, team 1] (null / missing = the arena's
 * sides.defaultFactions); a faction without a planet in catalog.factionPlanets gets the arena's planet. Different planets:
 * each half the first culture of its planet; the same planet: the first and the second culture (one culture only, e.g.
 * Venus: both the same - the mirrored pieces then differ by pickPiece's shared-candidates rule).
 */
export function sideCultures(arena, catalog, planets, factions) {
  const errors = [];
  const facs = [];
  const ids = [];
  for (let s = 0; s < SIDES; s++) {
    const given = Array.isArray(factions) && typeof factions[s] === 'string' ? factions[s] : null;
    const f = given ?? arena.sides?.defaultFactions?.[s] ?? null;
    facs.push(f);
    let p = f ? catalog.factionPlanets?.[f] : null;
    if (f && !p) errors.push(`faction "${f}" has no planet in mapPieces.json factionPlanets`);
    if (!planets[p]) p = arena.planet;
    if (!planets[p]) { errors.push(`arena "${arena.id}": unknown planet "${p}"`); p = Object.keys(planets)[0]; }
    ids.push(p);
  }
  const c0 = planets[ids[0]].cultures, c1 = planets[ids[1]].cultures;
  const cultures = [c0[0], ids[0] === ids[1] ? c1[1 % c1.length] : c1[0]];
  return { factions: facs, planets: ids, cultures, errors };
}

/** 32-bit hash of a slot position (0.1 m) and a salt (role) - mirror slots folded into side 0 share it */
function slotHash(x, z, salt) {
  let h = Math.imul(Math.round(x * 10), 73856093) ^ Math.imul(Math.round(z * 10), 19349663) ^ Math.imul(salt, 83492791);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
}

function textSalt(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

/** Pieces of a role for a culture: its own, else another culture of the planet, else neutral (substitution noted) */
function roleCandidates(catalog, role, culture, planetCultures, warnings) {
  const def = catalog.roles?.[role];
  if (!def) throw new Error(`mapPieces.json: unknown role "${role}"`);
  const own = def.pieces?.[culture];
  if (own?.length) return own;
  for (const c of planetCultures) {
    if (c !== culture && def.pieces?.[c]?.length) { warnings.add(`role "${role}": no "${culture}" pieces, "${c}" used`); return def.pieces[c]; }
  }
  if (def.pieces?.[NEUTRAL]?.length) { warnings.add(`role "${role}": no "${culture}" pieces, neutral used`); return def.pieces[NEUTRAL]; }
  throw new Error(`mapPieces.json: role "${role}" has no pieces for "${culture}" or its planet`);
}

/**
 * How piece `id` fits a box w x d x h (world axes) with fit mode `def.fit`: { q (quarter turn), sxW, szW, sy (world
 * scales), count, tile (along x?), ratio (largest / smallest scale that matters) }. variant 0 / 1 picks between the two
 * quarter turns that align the piece's long axis with the box's.
 */
export function fitPiece(catalog, id, w, d, h, def, variant) {
  const b0 = placementBounds(catalog, { piece: id, x: 0, z: 0, rot: 0 });
  const bw0 = b0.maxX - b0.minX, bd0 = b0.maxZ - b0.minZ, bh = b0.h;
  const alongX = w >= d;
  const turned = alongX !== (bw0 >= bd0);
  const q = (turned ? 1 : 0) + 2 * (variant & 1);
  const bw = turned ? bd0 : bw0, bd = turned ? bw0 : bd0;
  if (def.fit === 'uniform') {
    const s = Math.min(w / bw, d / bd, def.maxScale ?? Infinity);
    return { q, sxW: s, szW: s, sy: s, count: 1, alongX, ratio: 1 };
  }
  const sy = h / bh;
  if (def.fit === 'tile') {
    const len = alongX ? bw : bd, L = alongX ? w : d;
    const count = Math.max(1, Math.round(L / len));
    const along = L / count / len, across = (alongX ? d / bd : w / bw);
    return { q, sxW: alongX ? along : across, szW: alongX ? across : along, sy, count, alongX,
      ratio: Math.max(along, sy) / Math.min(along, sy) };
  }
  const sxW = w / bw, szW = d / bd;
  return { q, sxW, szW, sy, count: 1, alongX, ratio: Math.max(sxW, szW, sy) / Math.min(sxW, szW, sy) };
}

/**
 * The piece for a slot: candidates of the culture whose fit ratio <= def.stretch (all of them for uniform), one of them by
 * the folded position's hash. None fits: the least stretched (warning).
 * [C129 round 2] When both halves end up with the SAME candidate list (same culture, or a culture substituted by the
 * other half's - earth_colonial -> earth), side 1 takes another piece than side 0's mirror slot: another fitting one,
 * else the least stretched other candidate (warning); only a role with a single piece repeats (warning).
 * Returns { id, fit, shared } (shared = the halves share the candidates).
 */
function pickPiece(catalog, slot, side, ctx) {
  const def = catalog.roles?.[slot.role];
  if (!def) throw new Error(`mapPieces.json: unknown role "${slot.role}"`);
  const cands = roleCandidates(catalog, slot.role, ctx.cultures[side], ctx.planetCultures[side], ctx.warnings);
  const other = roleCandidates(catalog, slot.role, ctx.cultures[1 - side], ctx.planetCultures[1 - side], ctx.warnings);
  const shared = cands === other;
  const canon = side === 0 ? { x: slot.x, z: slot.z } : ctx.divider.mirror(slot.x, slot.z, { x: 0, z: 0 });
  const h = slotHash(canon.x, canon.z, textSalt(slot.role));
  const variant = (h >>> 8) & 1;
  const fits = [];
  const all = [];
  for (const id of cands) {
    // a mirror slot has w and d swapped: the ratios (and so `fits`) are the same as its side 0 twin's
    const fit = fitPiece(catalog, id, slot.w, slot.d, slot.h ?? 1, def, variant);
    all.push({ id, fit });
    if (def.fit === 'uniform' || fit.ratio <= (def.stretch ?? Infinity)) fits.push({ id, fit });
  }
  all.sort((a, b) => a.fit.ratio - b.fit.ratio);
  const first = fits.length ? fits[h % fits.length] : all[0];
  if (!fits.length) {
    ctx.warnings.add(`role "${slot.role}" ${ctx.cultures[side]}: no piece fits ${slot.w} x ${slot.d} x ${slot.h} within stretch ${def.stretch}, "${first.id}" stretched ${first.fit.ratio.toFixed(2)}x`);
  }
  if (!shared || side === 0) return { ...first, shared };
  // side 1 with the same candidates: side 0's mirror slot chose `first` (same canonical hash, same fits) - take another
  const rest = fits.filter((f) => f.id !== first.id);
  if (rest.length) return { ...rest[h % rest.length], shared };
  const fallback = all.find((f) => f.id !== first.id);
  if (fallback) {
    ctx.warnings.add(`role "${slot.role}" ${ctx.cultures[side]}: mirrored slot needs another piece, "${fallback.id}" stretched ${fallback.fit.ratio.toFixed(2)}x`);
    return { ...fallback, shared };
  }
  ctx.warnings.add(`role "${slot.role}" ${ctx.cultures[side]}: a single piece, mirrored slots look the same`);
  return { ...first, shared };
}

/** Placements { piece, x, z, rot, scale, sx, sy, sz } of one chosen piece filling a slot box (several tiles for 'tile') */
export function slotPlacements(catalog, slot, id, fit, out = []) {
  const rot = fit.q * 90;
  const b = placementBounds(catalog, { piece: id, x: 0, z: 0, rot });   // turned, unscaled
  const cx = (b.minX + b.maxX) / 2 * fit.sxW, cz = (b.minZ + b.maxZ) / 2 * fit.szW;
  const odd = (fit.q & 1) === 1;
  const L = fit.alongX ? slot.w : slot.d;
  for (let i = 0; i < fit.count; i++) {
    const off = -L / 2 + (i + 0.5) * L / fit.count;
    const tx = slot.x + (fit.alongX ? off : 0), tz = slot.z + (fit.alongX ? 0 : off);
    out.push({ piece: id, x: tx - cx, z: tz - cz, rot, scale: 1,
      sx: odd ? fit.szW : fit.sxW, sy: fit.sy, sz: odd ? fit.sxW : fit.szW, ...(slot.detail !== undefined ? { detail: slot.detail } : {}) });
  }
  return out;
}

/**
 * World bounds { minX, maxX, minZ, maxZ, h } of a placement with per-axis scales sx / sy / sz (local) and rot
 * (placementBounds handles only a uniform scale)
 */
export function scaledPlacementBounds(catalog, p) {
  const b = placementBounds(catalog, { piece: p.piece, x: 0, z: 0, rot: p.rot ?? 0 });
  const s = p.scale ?? 1;
  const odd = (((Math.round(p.rot ?? 0) / 90) % 2) + 2) % 2 === 1;
  const sxW = s * (odd ? (p.sz ?? 1) : (p.sx ?? 1)), szW = s * (odd ? (p.sx ?? 1) : (p.sz ?? 1));
  return { minX: p.x + b.minX * sxW, maxX: p.x + b.maxX * sxW, minZ: p.z + b.minZ * szW, maxZ: p.z + b.maxZ * szW, h: b.h * s * (p.sy ?? 1) };
}

/** Edge side midpoints (MAP_EDGE ids) and corners (signs) for the side lookup */
const EDGE_SIDES = Object.freeze({ north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] });
const EDGE_CORNERS = Object.freeze({ nw: [-1, -1], ne: [1, -1], se: [1, 1], sw: [-1, 1] });

/**
 * The arena for the view with the side cultures applied (see the header). factions: [team 0, team 1] or null; team =
 * the local player's team (look / sky). Throws only on unusable data (unknown divider / role); errors and warnings
 * are returned for the console.
 */
export function resolveMapSides({ arena, catalog, planets, settings, factions = null, team = 0, cfg }) {
  const divider = mapDivider(arena);
  const sc = sideCultures(arena, catalog, planets, factions);
  const errors = [...sc.errors];
  const warnings = new Set();
  const ctx = {
    divider, cultures: sc.cultures, warnings,
    planetCultures: sc.planets.map((p) => planets[p].cultures),
  };
  const half = arena.size / 2;
  const slotPieces = [];
  const choices = [];   // piece id per slot (tests)
  const shared = [];    // per slot: both halves share the role's candidates (tests: mirrored slots must differ)
  for (const slot of arena.slots ?? []) {
    const side = divider.side(slot.x, slot.z);
    const pick = pickPiece(catalog, slot, side, ctx);
    choices.push(pick.id);
    shared.push(pick.shared);
    slotPlacements(catalog, slot, pick.id, pick.fit, slotPieces);
  }
  const backdrop = [];
  for (const b of arena.backdrop ?? []) {
    if (b.piece) { backdrop.push(b); continue; }   // a fixed piece (neutral props) passes through
    const side = divider.side(b.x, b.z);
    const pick = pickPiece(catalog, { ...b, h: 1 }, side, ctx);
    slotPlacements(catalog, b, pick.id, pick.fit, backdrop);
  }
  // edge: tiles of the side's wall piece per arena side, corner blocks of the corner's side
  let edge = arena.edge ?? null;
  if (edge?.role) {
    const sides = {};
    const tile = arena.size / Math.max(1, edge.tiles ?? 1);   // length of one wall tile
    for (const [id, [nx, nz]] of Object.entries(EDGE_SIDES)) {
      const side = divider.side(nx * half, nz * half);
      const pick = pickPiece(catalog, { role: edge.role, x: nx * half, z: nz * half, w: tile, d: cfg.edgeSlot.d, h: cfg.edgeSlot.h }, side, ctx);
      sides[id] = { wall: pick.id, tiles: edge.tiles };
    }
    const cornerPieces = {};
    if (edge.cornerRole) {
      const c = cfg.cornerSlot;
      for (const [id, [sx, sz]] of Object.entries(EDGE_CORNERS)) {
        // a corner on the divider (z = x: nw, se) would fall to side 0 both times: fixed sides from the config
        const x = sx * half, z = sz * half;
        const onLine = Math.abs(divider.line.a * x + divider.line.b * z + divider.line.c) < 1e-6;
        const side = onLine && cfg.tieCorners?.[id] !== undefined ? cfg.tieCorners[id] : divider.side(x, z);
        cornerPieces[id] = pickPiece(catalog, { role: edge.cornerRole, x, z, w: c.w, d: c.d, h: c.h }, side, ctx).id;
      }
    }
    edge = { ...edge, wall: sides.south.wall, sides, cornerPieces };
  }
  // ground: role names -> 'a.<surface>' / 'b.<surface>' of each half's planet, split along the divider
  const surfaces = {};
  const groundName = (role, side) => {
    const name = cfg.surfaces[sc.planets[side]]?.[role] ?? role;
    const palette = planets[sc.planets[side]].ground.surfaces;
    if (!palette[name]) errors.push(`MAP_SIDES.surfaces.${sc.planets[side]}.${role}: "${name}" is not a surface of the planet`);
    const key = SIDE_PREFIX[side] + name;
    surfaces[key] = palette[name] ?? Object.values(palette)[0];
    return key;
  };
  let ground = arena.ground ?? null;
  if (ground) {
    const g = arena.ground;
    ground = {
      ...g,
      base: groundName(g.base, 0),
      rects: (g.rects ?? []).map((r) => ({ ...r, surface: groundName(r.surface, divider.side(r.x, r.z)) })),
      strokes: (g.strokes ?? []).map((s) => ({ ...s, surface: groundName(s.surface, 0), alt: groundName(s.surface, 1) })),
      split: g.split ? { ...divider.line, soft: g.split.soft ?? cfg.soft, surface: groundName(g.split.surface, 1) } : null,
    };
  }
  // look / sky / light of the player's team's planet (or the arena's planet), the ground palette of both halves
  const lookPlanet = cfg.lookFromTeam ? sc.planets[team === 1 ? 1 : 0] : arena.planet;
  const base = resolveMapEnvironment(planets, settings, { ...arena, planet: lookPlanet });
  const cultures = [...new Set(sc.planets.flatMap((p) => planets[p].cultures))];
  const env = { ...base, cultures, ground: { ...base.ground, surfaces }, errors: [...base.errors] };
  return {
    arena: { ...arena, pieces: [...(arena.pieces ?? []), ...slotPieces], backdrop, edge, ground },
    env,
    sides: { factions: sc.factions, planets: sc.planets, cultures: sc.cultures },
    choices,
    shared,
    errors,
    warnings: [...warnings],
  };
}

/**
 * Checks of a sided arena for every pair of factions of catalog.factionPlanets: divider and roles known, every slot /
 * backdrop / edge resolves, every chosen piece is of its half's planet (or neutral), mirrored slots of the same culture
 * get different pieces where the role has more than one. { errors, warnings } (warnings: substitutions, stretching).
 */
export function validateMapSides(arena, catalog, planets, settings, cfg) {
  const errors = [];
  const warnings = new Set();
  let divider;
  try { divider = mapDivider(arena); } catch (err) { return { errors: [err.message], warnings: [] }; }
  for (const s of [...(arena.slots ?? []), ...(arena.backdrop ?? []).filter((b) => !b.piece)]) {
    if (!catalog.roles?.[s.role]) errors.push(`slot (${s.x}, ${s.z}): unknown role "${s.role}"`);
    if (!(s.w > 0) || !(s.d > 0)) errors.push(`slot (${s.x}, ${s.z}): needs w, d > 0`);
  }
  for (const s of arena.slots ?? []) if (!(s.h > 0)) errors.push(`slot (${s.x}, ${s.z}): needs h > 0`);
  if (errors.length) return { errors, warnings: [] };
  const factions = Object.keys(catalog.factionPlanets ?? {});
  if (!factions.length) errors.push('mapPieces.json: no factionPlanets');
  const pieceCulture = (id) => {
    const def = catalog.pieces[id];
    if (def?.culture) return def.culture;
    const m = def?.members?.[0];
    return m ? pieceCulture(m.piece) : NEUTRAL;
  };
  for (const fa of factions) {
    for (const fb of factions) {
      let r;
      try { r = resolveMapSides({ arena, catalog, planets, settings, factions: [fa, fb], team: 0, cfg }); } catch (err) { errors.push(`${fa} / ${fb}: ${err.message}`); continue; }
      for (const e of r.errors) errors.push(`${fa} / ${fb}: ${e}`);
      for (const w of r.warnings) warnings.add(w);
      const allowed = r.sides.planets.map((p) => new Set([...planets[p].cultures, NEUTRAL]));
      for (const p of [...r.arena.pieces, ...r.arena.backdrop]) {
        const side = divider.side(p.x, p.z);
        const c = pieceCulture(p.piece);
        // a uniform backdrop piece may sit with its pivot over the divider; check by the culture of either planet then
        if (!allowed[side].has(c) && !allowed[1 - side].has(c)) errors.push(`${fa} / ${fb}: "${p.piece}" (${c}) at (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) is of neither planet`);
      }
      // [C129 round 2] mirrored slot pairs: different pieces whenever the halves share the role's candidates after the
      // substitution (same culture, or earth_colonial -> earth), not just when the culture names match
      const bySlot = r.choices;
      for (const [i, j] of mirrorPairs(arena, divider)) {
        if (!r.shared[i] || !bySlot[i] || bySlot[i] !== bySlot[j]) continue;
        const msg = `${fa} / ${fb}: mirrored slots ${i} / ${j} both "${bySlot[i]}"`;
        const n = roleCandidates(catalog, arena.slots[i].role, r.sides.cultures[0], planets[r.sides.planets[0]].cultures, new Set()).length;
        if (n > 1) errors.push(msg);
        else warnings.add(`${msg} (the role has a single piece)`);
      }
    }
  }
  return { errors: [...new Set(errors)], warnings: [...warnings] };
}

/** Index pairs [i, j] of slots that mirror each other over the divider (same role, w / d swapped, 0.05 m) */
export function mirrorPairs(arena, divider) {
  const slots = arena.slots ?? [];
  const key = (x, z) => `${Math.round(x * 20)}|${Math.round(z * 20)}`;
  const at = new Map();
  slots.forEach((s, i) => at.set(key(s.x, s.z), i));
  const out = [];
  slots.forEach((s, i) => {
    if (divider.side(s.x, s.z) !== 0) return;
    divider.mirror(s.x, s.z, _m);
    const j = at.get(key(_m.x, _m.z));
    if (j !== undefined && j !== i) out.push([i, j]);
  });
  return out;
}
