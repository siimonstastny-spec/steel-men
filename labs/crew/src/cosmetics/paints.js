// STEEL MEN: Crew - the mech paint palette (block C136): loads data/paints.json once (the menu, the arena view and the tests
// share the promise) and answers "which colour is paint id X". Looks only. Fetch only in loadPaintPalette; the rest is pure.
//
//   const pal = await loadPaintPalette();   // { defaultId, ids: [id], colors: [0xrrggbb] } - never rejects (fallback: blue)
//   paintPaletteNow()                       // the loaded palette or null (sync: the arena view asks per frame until it is there)
//   paintIndex(pal, id)                     // palette index of id; unknown / bad id -> the default's index
//   cleanPaintId(v)                         // shape only: a stored / received id or null
//   await loadSidePaints(); sidePaintsNow(); campaignTeamColors(sides, plan)   // campaign: colour per team from the mission
//                                           // sides (data/campaign/sides.json, as the RTS missions' sides[].color)
import { COSMETICS_ROOT_URL } from '../config/cosmetics.js';
import { PAINT_DATA, PAINT_DEFAULT, PAINT_LIMITS, PAINT_SIDES } from '../config.js';

const HEX_RE = /^#?([0-9a-f]{6})$/i;

let job = null;
let loaded = null;

/** A paint id in shape (stored in the profile, received over the network) or null */
export const cleanPaintId = (v) => (typeof v === 'string' && PAINT_LIMITS.idPattern.test(v) ? v : null);

/** The palette of the fallback colour alone (no data file) */
export function fallbackPalette() {
  return Object.freeze({ defaultId: PAINT_DEFAULT.id, ids: Object.freeze([PAINT_DEFAULT.id]),
    colors: Object.freeze([PAINT_DEFAULT.color]), problems: Object.freeze([]) });
}

/**
 * The palette of raw data/paints.json: colours with a valid id (first of a repeated id wins) and #rrggbb colour, at most
 * PAINT_LIMITS.maxColors; the default = data `default` when listed, else the first colour. Nothing valid: fallbackPalette().
 */
export function buildPaintPalette(raw) {
  const ids = [];
  const colors = [];
  const problems = [];
  const list = Array.isArray(raw?.colors) ? raw.colors : [];
  for (const c of list) {
    if (ids.length >= PAINT_LIMITS.maxColors) { problems.push('paints: too many colours'); break; }
    const id = cleanPaintId(c?.id);
    const m = typeof c?.color === 'string' ? HEX_RE.exec(c.color) : null;
    if (!id || !m || ids.includes(id)) { problems.push(`paints: bad colour ${JSON.stringify(c?.id ?? null)}`); continue; }
    ids.push(id);
    colors.push(parseInt(m[1], 16));
  }
  if (ids.length === 0) return fallbackPalette();
  const def = cleanPaintId(raw?.default);
  const defaultId = def && ids.includes(def) ? def : ids[0];
  return Object.freeze({ defaultId, ids: Object.freeze(ids), colors: Object.freeze(colors), problems: Object.freeze(problems) });
}

/** The palette (cached); a failed load gives the fallback palette and is tried again on the next call */
export function loadPaintPalette({ rootUrl = COSMETICS_ROOT_URL, fresh = false } = {}) {
  if (job && !fresh) return job;
  const run = fetch(new URL(PAINT_DATA.file, rootUrl)).then((res) => {
    if (!res.ok) throw new Error(`${PAINT_DATA.file}: HTTP ${res.status}`);
    return res.json();
  }).then((raw) => {
    const pal = buildPaintPalette(raw);
    loaded = pal;
    return pal;
  }).catch((err) => {
    console.warn('[crew] paints not loaded', err);
    if (job === run) job = null;
    return fallbackPalette();
  });
  job = run;
  return run;
}

/** The loaded palette or null (not loaded yet / failed) */
export const paintPaletteNow = () => loaded;

/** Palette index of a paint id; an unknown / bad id = the default's */
export function paintIndex(pal, id) {
  const k = typeof id === 'string' ? pal.ids.indexOf(id) : -1;
  return k >= 0 ? k : Math.max(0, pal.ids.indexOf(pal.defaultId));
}

/** Colour (0xrrggbb) of a paint id (unknown = the default's) */
export const paintColor = (pal, id) => pal.colors[paintIndex(pal, id)];

/** Forgets the cached data (tests) */
export function resetPaintPalette() { job = null; loaded = null; sidesJob = null; sidesLoaded = null; }

// ---------------------------------------------------------------------------------- [C136] campaign mission sides

let sidesJob = null;
let sidesLoaded = null;
const KEY_RE = /^[a-zA-Z0-9_-]{1,32}$/;

/** A colour of data/campaign/sides.json: '#rrggbb' or a palette name -> 0xrrggbb, else null */
function sideColor(v, palette) {
  if (typeof v !== 'string') return null;
  const hex = HEX_RE.exec(v.startsWith('#') ? v : '');
  if (hex) return parseInt(hex[1], 16);
  return Object.hasOwn(palette, v) ? palette[v] : null;
}

/**
 * Cleaned data/campaign/sides.json: { palette: { name: 0xrrggbb }, defaults: { allies, enemies, neutral } (colours),
 * bands: { band: colour }, missions: { id: { side | band: colour } } }. Bad entries are dropped (problems lists them).
 */
export function buildSidePaints(raw) {
  const problems = [];
  const palette = {};
  for (const [k, v] of Object.entries(raw?.palette ?? {}).slice(0, PAINT_SIDES.maxPalette)) {
    const m = KEY_RE.test(k) && typeof v === 'string' ? HEX_RE.exec(v) : null;
    if (m) palette[k] = parseInt(m[1], 16); else problems.push(`sides: bad palette entry ${k}`);
  }
  const colorsOf = (obj, where) => {
    const out = {};
    for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) {
      const c = KEY_RE.test(k) ? sideColor(v, palette) : null;
      if (c === null) problems.push(`sides: ${where}.${k} unknown colour ${JSON.stringify(v)}`); else out[k] = c;
    }
    return out;
  };
  const defaults = colorsOf(raw?.defaults, 'defaults');
  const bands = colorsOf(raw?.bands, 'bands');
  const missions = {};
  for (const [id, sides] of Object.entries(raw?.missions ?? {}).slice(0, PAINT_SIDES.maxMissions)) {
    if (KEY_RE.test(id)) missions[id] = colorsOf(sides, `missions.${id}`);
  }
  return { palette, defaults, bands, missions, problems };
}

/** data/campaign/sides.json cleaned (cached; never rejects: a failed load = no side colours, null, tried again next call) */
export function loadSidePaints({ rootUrl = COSMETICS_ROOT_URL, fresh = false } = {}) {
  if (sidesJob && !fresh) return sidesJob;
  const run = fetch(new URL(PAINT_DATA.sidesFile, rootUrl)).then((res) => {
    if (!res.ok) throw new Error(`${PAINT_DATA.sidesFile}: HTTP ${res.status}`);
    return res.json();
  }).then((raw) => {
    sidesLoaded = buildSidePaints(raw);
    return sidesLoaded;
  }).catch((err) => {
    console.warn('[crew] campaign side colours not loaded', err);
    if (sidesJob === run) sidesJob = null;
    return null;
  });
  sidesJob = run;
  return run;
}

/** The loaded side colours or null */
export const sidePaintsNow = () => sidesLoaded;

/**
 * Colour (0xrrggbb) per team of a campaign plan (match.campaign): [allies, enemies, ...plan.bands] - the mission's own
 * colour of the side / band (missions[plan.id]), else the band's (bands), else the palette entry named like the band, else
 * the default of its side. null = no data / no plan (the caller keeps the team colours).
 */
export function campaignTeamColors(sides, plan) {
  if (!sides || !plan) return null;
  const S = PAINT_SIDES;
  const own = sides.missions[plan.id] ?? {};
  const pick = (key, side) => own[key] ?? sides.bands[key] ?? sides.palette[key] ?? sides.defaults[side] ?? null;
  const out = [own[S.allies] ?? sides.defaults[S.allies] ?? null, own[S.enemies] ?? sides.defaults[S.enemies] ?? null];
  for (const band of Array.isArray(plan.bands) ? plan.bands : []) out.push(pick(band, S.neutral));
  return out;
}
