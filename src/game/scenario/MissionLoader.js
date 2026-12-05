// Steel Men – mission data loading and validation (DESIGN 2, 3, 8). Pure functions apart from the fetches.
//   loadMissionJson(id)     data/campaign/missions/<id>.json (tries the id as given, then lower case: 'M01' → m01.json)
//   loadCampaign(cid)       data/campaign/<cid>.json, null when missing
//   loadCampaignData()      { profiles, loadouts, entities, characters } – a missing file is an empty object
//   validateMission(json, data, { coop, tutorial }) → { def, errors[] }
// validateMission never changes `json` (settings.campaign.mission keeps the raw file for saves / replays). The returned
// MissionDef is a deep copy with: coop patch applied (opts.coop, DESIGN 8), side `team` / `seat` / `colorHex`, seconds
// converted to ticks once (round(s × SIM.tickRate)) next to the seconds, conditions / actions linked to the registry
// (`_h`, `_op`) and checked (unknown types, unknown ids). Errors do not stop loading – the caller decides.
// [UPR2b] opts.tutorial (settings.campaign.tutorial, a start choice like the difficulty): def.tutorialActive = the mission's
// `tutorial` id when the choice is on and the mission has one, else null (Scenario → world.scenario.tutorial).
import { SCENARIO, SIM, TUTORIAL } from '../../config.js';
import { getCondition, getAction } from './registry.js';
import './conditions.js'; // K1 catalog registers itself
import './actions.js';

/** ai.mode values that run as an economic AI seat (AiPlayer); the others are driven by the scenario (DESIGN 6) */
export const AI_SEAT_MODES = ['fullBase', 'fortress', 'ally'];
export const AI_MODES = [...AI_SEAT_MODES, 'waves', 'patrol', 'civilians', 'convoy', 'script'];
export const SIDE_GROUPS = ['@players', '@enemies', '@allies', '@neutral', '*'];
export const OBJECTIVE_STATES = ['active', 'done', 'failed', 'hidden'];
export const TIMER_LEVERS = ['firstAttack', 'waveInterval', 'holdTimer', 'deadline'];

/** Seconds → ticks (data are in seconds, the engine counts ticks) */
export const secondsToTicks = (s) => Math.max(0, Math.round((Number(s) || 0) * SIM.tickRate));

async function fetchJson(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.warn(`[scenario] ${url} not loaded`, err);
    return null;
  }
}

/** Mission file by id or file name; null when not found */
export async function loadMissionJson(id) {
  const base = SCENARIO.missionsUrl;
  return (await fetchJson(`${base}${id}.json`)) ?? (String(id).toLowerCase() !== String(id)
    ? await fetchJson(`${base}${String(id).toLowerCase()}.json`) : null);
}

/** Campaign file (mission order, unlocks, heroes); null when missing */
export async function loadCampaign(cid) {
  return fetchJson(`${SCENARIO.campaignsUrl}${cid}.json`);
}

/** Shared campaign data; a missing file gives an empty object (never a failure) */
export async function loadCampaignData() {
  const names = ['profiles', 'loadouts', 'entities', 'characters'];
  const files = await Promise.all(names.map((n) => fetchJson(`${SCENARIO.campaignsUrl}${n}.json`)));
  const out = {};
  names.forEach((n, i) => { out[n] = files[i] && typeof files[i] === 'object' ? files[i] : {}; });
  return out;
}

/** Palette key or '#rrggbb' → '#rrggbb', null when unknown */
export function resolveColor(color, palette) {
  if (typeof color !== 'string') return null;
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase();
  const p = palette?.[color];
  return typeof p === 'string' && /^#[0-9a-f]{6}$/i.test(p) ? p.toLowerCase() : null;
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------- coop patch (DESIGN 8) ----------

/** Applies a patch object: `key` replaces, `key+` appends to an array */
function applyPatch(target, patch) {
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (k.endsWith('+')) {
      const key = k.slice(0, -1);
      target[key] = [...(Array.isArray(target[key]) ? target[key] : []), ...(Array.isArray(v) ? clone(v) : [clone(v)])];
    } else target[k] = clone(v);
  }
}

/** Patch entries by id: { id, patch: {…} } or { id, …keys }; an unknown id adds the entry as new */
function patchById(list, entries, label, errors) {
  for (const e of entries ?? []) {
    if (!e?.id) { errors.push(`coop.${label}: entry without id`); continue; }
    const target = list.find((x) => x.id === e.id);
    if (!target) { const { patch, ...rest } = e; list.push(clone(patch ? { id: e.id, ...patch } : rest)); continue; }
    if (e.patch) applyPatch(target, e.patch);
    else { const { id, ...rest } = e; applyPatch(target, rest); }
  }
}

const anchorIsStart = (entry) => entry.at === 'start' || entry.base === 'start';

function applyCoop(def, errors) {
  const c = isObj(def.coop) ? def.coop : {};
  const player = def.sides.find((s) => s.role === 'player' && (s.controller ?? 'human') === 'human');
  if (!player) { errors.push('coop: no human player side to copy'); return; }
  const side = clone(player);
  side.id = c.sideId ?? `${player.id}B`;
  side.color = c.color ?? 'coopB';
  side.start = c.start ?? '1b';
  side.startAt = c.startAt ?? null; // [col, row] until the map has a second start (K11)
  side.coopOf = player.id;
  // byDistance: start-anchored entries are copied to the partner's start; marker-anchored ones stay on the player side
  // and MissionSetup gives each to the nearer of both starts (equal distance → A)
  side.place = (player.place ?? []).filter(anchorIsStart).map(clone);
  if (c.resources) side.resources = clone(c.resources);
  player.coopSplit = c.split ?? 'byDistance';
  player.coopPartner = side.id;
  def.sides.push(side);
  if (!Array.isArray(def.objectives)) def.objectives = [];
  if (!Array.isArray(def.triggers)) def.triggers = [];
  patchById(def.objectives, c.objectives, 'objectives', errors);
  patchById(def.triggers, c.triggers, 'triggers', errors);
  if (isObj(c.waves)) {
    def.waves = isObj(def.waves) ? def.waves : {};
    for (const [name, w] of Object.entries(c.waves)) {
      if (isObj(def.waves[name]) && !w.replace) applyPatch(def.waves[name], w.patch ?? w);
      else def.waves[name] = clone(w.patch ?? w);
    }
  }
  def.heroes = isObj(def.heroes) ? def.heroes : {};
  if (def.heroes.A && !def.heroes.B) def.heroes.B = { ...clone(def.heroes.A), side: side.id };
  else if (def.heroes.B && !def.heroes.B.side) def.heroes.B.side = side.id;
  if (c.coefficient != null) def.coefficient = c.coefficient;
  if (c.maxUnits != null) def.maxUnits = c.maxUnits;
}

// ---------- validation / compile ----------

/** Compile context handed to condition / action compile hooks */
function makeContext(def, errors) {
  const sideIds = new Set(def.sides.map((s) => s.id));
  const ctx = {
    def,
    error: (msg) => errors.push(msg),
    ticks: secondsToTicks,
    isSideRef: (ref) => typeof ref === 'string' && (SIDE_GROUPS.includes(ref) || sideIds.has(ref)),
    checkSide(ref, path) {
      if (ref === undefined) return;
      const list = Array.isArray(ref) ? ref : [ref];
      for (const r of list) if (!ctx.isSideRef(r)) errors.push(`${path}: unknown side "${r}"`);
    },
    checkObjective(id, path) { if (!def.objectives.some((o) => o.id === id)) errors.push(`${path}: unknown objective "${id}"`); },
    checkTimer(id, path) { if (!def.timers.some((t) => t.id === id)) errors.push(`${path}: unknown timer "${id}"`); },
    checkWave(name, path) {
      if (typeof name === 'string' && !def.waves[name]) errors.push(`${path}: unknown wave "${name}"`);
      else if (isObj(name)) ctx.checkSide(name.side, `${path}.side`);
    },
    triggerRefs: [], // [id, path] checked once every trigger id is known
    checkTrigger(id, path) { ctx.triggerRefs.push([id, path]); },
    /** Unit / target reference: tag:, m:, wave:, @hero[:slot], side reference */
    checkTarget(ref, path) {
      if (typeof ref !== 'string' || !ref) { errors.push(`${path}: target missing`); return; }
      if (/^(tag|m|wave|entity):/.test(ref) || ref === '@hero' || ref.startsWith('@hero:')) return;
      if (!ctx.isSideRef(ref)) errors.push(`${path}: unknown target "${ref}"`);
    },
    compileCond: (node, path) => compileCond(node, ctx, path),
    compileList: (list, path) => compileList(list, ctx, path),
  };
  return ctx;
}

/** Condition tree: { all }, { any }, { not }, leaf { type } → _op 1 / 2 / 3 / 4 (+ _h on leaves) */
function compileCond(node, ctx, path) {
  if (!isObj(node)) { ctx.error(`${path}: condition missing`); return; }
  if (Array.isArray(node.all)) { node._op = 1; node.all.forEach((c, i) => compileCond(c, ctx, `${path}.all[${i}]`)); return; }
  if (Array.isArray(node.any)) { node._op = 2; node.any.forEach((c, i) => compileCond(c, ctx, `${path}.any[${i}]`)); return; }
  if ('not' in node) { node._op = 3; compileCond(node.not, ctx, `${path}.not`); return; }
  const h = getCondition(node.type);
  if (!h) { ctx.error(`${path}: unknown condition type "${node.type}"`); node._op = 0; return; }
  node._op = 4;
  Object.defineProperty(node, '_h', { value: h, enumerable: false, configurable: true });
  try { h.compile?.(node, ctx, path); } catch (err) { ctx.error(`${path}: ${err.message}`); }
}

function compileList(list, ctx, path) {
  if (list === undefined) return;
  if (!Array.isArray(list)) { ctx.error(`${path}: action list must be an array`); return; }
  list.forEach((a, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(a)) { ctx.error(`${p}: action missing`); return; }
    const h = getAction(a.type);
    if (!h) { ctx.error(`${p}: unknown action type "${a.type}"`); return; }
    Object.defineProperty(a, '_h', { value: h, enumerable: false, configurable: true });
    try { h.compile?.(a, ctx, p); } catch (err) { ctx.error(`${p}: ${err.message}`); }
  });
}

/**
 * @param {object} json   mission file (never changed)
 * @param {object} [data] { profiles, loadouts, entities, characters, campaign? }
 * @param {{coop?: boolean, tutorial?: boolean}} [opts]  tutorial: the player's start choice (true = tutorial on)
 * @returns {{def: object|null, errors: string[]}}
 */
export function validateMission(json, data = {}, { coop = false, tutorial = false } = {}) {
  const errors = [];
  if (!isObj(json)) return { def: null, errors: ['mission: not an object'] };
  const def = clone(json);
  if (!def.id) errors.push('mission: id missing');
  if (!def.map) errors.push('mission: map missing');
  if (!Array.isArray(def.sides) || !def.sides.length) return { def: null, errors: [...errors, 'mission: sides missing'] };
  def.objectives = Array.isArray(def.objectives) ? def.objectives : [];
  def.triggers = Array.isArray(def.triggers) ? def.triggers : [];
  def.timers = Array.isArray(def.timers) ? def.timers : [];
  def.waves = isObj(def.waves) ? def.waves : {};
  def.heroes = isObj(def.heroes) ? def.heroes : {};
  def.relations = Array.isArray(def.relations) ? def.relations : [];
  def.coopActive = Boolean(coop);
  if (coop) applyCoop(def, errors);
  // [UPR2b] tutorial id of the mission (data/campaign/tutorials/<id>.json); active only when the start choice says so
  if (def.tutorial != null && !(typeof def.tutorial === 'string' && TUTORIAL.idPattern.test(def.tutorial))) {
    errors.push(`mission: tutorial must be an id (${TUTORIAL.idPattern})`);
    def.tutorial = null;
  }
  def.tutorialActive = tutorial === true && def.tutorial ? def.tutorial : null;

  // sides = teams in order
  const palette = data?.profiles?.palette ?? {};
  const ids = new Set();
  def.sides.forEach((s, team) => {
    const p = `sides[${team}]`;
    if (!s.id) errors.push(`${p}: id missing`);
    else if (ids.has(s.id)) errors.push(`${p}: duplicate id "${s.id}"`);
    ids.add(s.id);
    s.team = team;
    s.role ??= 'enemy';
    s.controller ??= s.role === 'player' ? 'human' : 'script';
    if (s.ai?.mode && !AI_MODES.includes(s.ai.mode)) errors.push(`${p}: unknown ai.mode "${s.ai.mode}"`);
    const aiSeat = AI_SEAT_MODES.includes(s.ai?.mode);
    if (s.controller === 'ai' && !aiSeat) errors.push(`${p}: controller "ai" needs ai.mode ${AI_SEAT_MODES.join('/')} – runs as script`);
    s.seat = s.controller === 'human' ? 'human' : aiSeat && s.controller === 'ai' ? 'ai' : 'script';
    s.colorHex = resolveColor(s.color, palette);
    if (s.color != null && !s.colorHex) errors.push(`${p}: unknown color "${s.color}"`);
    if (!s.race) errors.push(`${p}: race missing`);
    // UI name of the side (stats bar, diplomacy): every side except the human player's has one (i18n key, cs + en)
    if (/^[MVZR]\d\d$/.test(def.id) && s.role !== 'player' && !s.coopOf &&!(typeof s.nameKey === 'string' && s.nameKey)) errors.push(`${p}: nameKey missing (non-player side "${s.id}")`);
    s.place = Array.isArray(s.place) ? s.place : [];
  });
  if (!def.sides.some((s) => s.seat === 'human')) errors.push('mission: no human side');

  const ctx = makeContext(def, errors);
  def.relations.forEach((r, i) => {
    if (!Array.isArray(r) || r.length < 3) { errors.push(`relations[${i}]: [a, b, relation] expected`); return; }
    ctx.checkSide(r[0], `relations[${i}][0]`);
    ctx.checkSide(r[1], `relations[${i}][1]`);
    if (!['neutral', 'hostile', 'allied'].includes(r[2])) errors.push(`relations[${i}]: unknown relation "${r[2]}"`);
  });

  const objIds = new Set();
  def.objectives.forEach((o, i) => {
    if (!o.id || objIds.has(o.id)) errors.push(`objectives[${i}]: missing / duplicate id`);
    objIds.add(o.id);
    o.kind ??= 'main';
    o.start ??= 'active';
    if (!OBJECTIVE_STATES.includes(o.start)) errors.push(`objectives[${i}]: unknown start "${o.start}"`);
  });

  const timerIds = new Set();
  def.timers.forEach((t, i) => {
    if (!t.id || timerIds.has(t.id)) errors.push(`timers[${i}]: missing / duplicate id`);
    timerIds.add(t.id);
    t.ticks = secondsToTicks(t.seconds);
    if (t.lever != null && !TIMER_LEVERS.includes(t.lever)) errors.push(`timers[${i}]: unknown lever "${t.lever}"`);
  });

  for (const [name, w] of Object.entries(def.waves)) {
    if (!isObj(w)) { errors.push(`waves.${name}: not an object`); continue; }
    ctx.checkSide(w.side, `waves.${name}.side`);
    if (!Array.isArray(w.units) || !w.units.length) errors.push(`waves.${name}: units missing`);
  }

  for (const [slot, h] of Object.entries(def.heroes)) {
    if (!isObj(h)) { errors.push(`heroes.${slot}: not an object`); continue; }
    if (!def.sides.some((s) => s.id === h.side)) errors.push(`heroes.${slot}: unknown side "${h.side}"`);
    if (h.carrier && h.carrier !== 'crew') errors.push(`heroes.${slot}: carrier "${h.carrier}" not supported in K1 (crew)`);
  }

  const trigIds = new Set();
  def.triggers.forEach((tr, i) => {
    const p = `triggers[${i}]${tr?.id ? `(${tr.id})` : ''}`;
    if (!isObj(tr)) { errors.push(`${p}: not an object`); return; }
    if (!tr.id || trigIds.has(tr.id)) errors.push(`${p}: missing / duplicate id`);
    trigIds.add(tr.id);
    compileCond(tr.when, ctx, `${p}.when`);
    compileList(tr.do ?? [], ctx, `${p}.do`);
    const rep = tr.repeat;
    if (rep != null) {
      if (!isObj(rep)) errors.push(`${p}.repeat: object expected`);
      else {
        if (rep.times != null && !(Number.isInteger(rep.times) && rep.times >= 1)) errors.push(`${p}.repeat.times: integer ≥ 1 expected`);
        if (rep.every != null) rep.everyTicks = Math.max(1, secondsToTicks(rep.every));
      }
    }
  });
  for (const [id, path] of ctx.triggerRefs) if (!trigIds.has(id)) errors.push(`${path}: unknown trigger "${id}"`);

  // initial flags / counters: booleans are flags, numbers counters (a separate `counters` object is also accepted)
  const flags = {};
  const counters = {};
  for (const [k, v] of Object.entries(isObj(def.flags) ? def.flags : {})) {
    if (typeof v === 'number') counters[k] = v; else flags[k] = Boolean(v);
  }
  for (const [k, v] of Object.entries(isObj(def.counters) ? def.counters : {})) counters[k] = Number(v) || 0;
  def.initialFlags = flags;
  def.initialCounters = counters;
  return { def, errors };
}
