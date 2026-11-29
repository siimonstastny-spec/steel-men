// Steel Men – campaign tech filter (K1b, DESIGN 2.1 / 4.1, docs/campaign/UNLOCKS.md).
//
// One TechSet per team of the mission:
//   • human sides: base of the campaign profile + union of `unlocks` of missions 1..N of the campaign (N = this mission,
//     never the player's progress), minus the mission's `techDeny`. A mission outside the campaign order (test missions)
//     = unrestricted, techDeny still applies.
//   • seat 'ai' sides (fullBase / fortress / ally): everything up to `side.tech.tier` (default: campaign profile aiTier
//     for this mission, else the players' tier) – structures / vehicles / part kinds by stats requiresTier (per race),
//     research by research tier; the tier is granted (no research needed for it). Optional side.tech.grantResearch / deny.
//   • 'script' sides: unrestricted (scripted forces ignore production rules, DESIGN 2.2).
// The filter only takes away: faction exclusivity, requiresResearch and research tiers of Stats.canProduce still apply.
// Items already in the team's unlock record (finished research of an allowed research, salvage analysis) stay
// producible – only techDeny removes them.
// Lists: structures / vehicles / research = ids, parts = part sets ("Laser" = every part kind, "Recon:torso" = one
// kind), "*" = everything of the kind (e.g. techDeny { "structures": ["*"] } for a squad without buildings).
//
//   buildTech({ campaign, missionId, mission, stats, profiles? }) → { teams: TechSet[], warnings: string[] }
//   installTech(world, techSets)        Stats.setScenarioContext + grantResearch (Research.complete) + tier (grantTier),
//                                       once before the first tick, like StartResearch.applyStartResearch
//   allowTech(world, team, allow)       action `tech`: adds an unlocks-like object { structures, vehicles, parts,
//                                       research, grantResearch, tier, maxResearchTier } (and lifts techDeny of it)
//   uninstallTech(world)                forgets the sets + setScenarioContext(null) (Scenario.dispose)
//   TechSet.hashTech(mix)               state hash (digest updated on every change, no allocation in the hash)
// Deterministic: ids sorted wherever order matters, no randomness, no time.
import { tierFor, setScenarioContext, unlockKey } from '../../data/Stats.js';

const BASE_TIER = 1;
const WILDCARD = '*';
const SUB_SEPARATOR = ':';
const PART_KINDS = ['legs', 'torso', 'arm'];
/** Keys of unlocks / techDeny / allow objects */
const LIST_KEYS = ['structures', 'vehicles', 'parts', 'research'];
/** Stats.canProduce kind → list key (other kinds, e.g. crews, are never filtered) */
const LIST_OF_KIND = { structures: 'structures', vehicles: 'vehicles', partSets: 'parts', research: 'research' };
/** list key → stats.json section */
const STATS_SECTION = { structures: 'structures', vehicles: 'vehicles', parts: 'parts', research: 'research' };

/** Tech sets of installed matches (WeakMap: no reference keeps a finished world alive) */
const installed = new WeakMap();

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Ids of one kind: wildcard, whole ids, and (parts) single part kinds of a set */
class IdList {
  constructor() {
    this.any = false;
    this.ids = new Set();
    this.subs = new Map(); // id -> Set<sub>
  }

  add(entry) {
    if (typeof entry !== 'string' || !entry) return;
    if (entry === WILDCARD) { this.any = true; return; }
    const at = entry.indexOf(SUB_SEPARATOR);
    if (at < 0) { this.ids.add(entry); return; }
    const id = entry.slice(0, at);
    const sub = entry.slice(at + 1);
    let set = this.subs.get(id);
    if (!set) this.subs.set(id, (set = new Set()));
    set.add(sub);
  }

  /** Removes an entry: '*' clears everything, an id removes the id and all its part kinds, 'Set:kind' one kind */
  remove(entry) {
    if (typeof entry !== 'string' || !entry) return;
    if (entry === WILDCARD) { this.any = false; this.ids.clear(); this.subs.clear(); return; }
    const at = entry.indexOf(SUB_SEPARATOR);
    if (at < 0) { this.ids.delete(entry); this.subs.delete(entry); return; }
    const set = this.subs.get(entry.slice(0, at));
    set?.delete(entry.slice(at + 1));
    if (set && !set.size) this.subs.delete(entry.slice(0, at));
  }

  /** Hot path (canProduce): no allocation */
  has(id, sub) {
    if (this.any || this.ids.has(id)) return true;
    if (sub === null || sub === undefined) return false;
    const set = this.subs.get(id);
    return set !== undefined && set.has(sub);
  }

  /** Sorted entries (hash / debugging) */
  entries() {
    const out = [...this.ids];
    for (const [id, set] of this.subs) for (const sub of set) out.push(`${id}${SUB_SEPARATOR}${sub}`);
    if (this.any) out.push(WILDCARD);
    return out.sort(byText);
  }
}

const makeLists = () => Object.fromEntries(LIST_KEYS.map((k) => [k, new IdList()]));

/** Is a unit / part already in the team's unlock record (Stats.createUnlocks: { kind: Set | id[] })? */
function inUnlocked(unlocked, kind, id, sub) {
  const rec = unlocked?.[kind];
  if (!rec) return false;
  const withSub = sub !== null && sub !== undefined && sub !== '';
  // unlockKey: cached 'Set:kind' string (same as Stats.unlockId) – no allocation in the hot path
  if (rec instanceof Set) return rec.has(id) || (withSub && rec.has(unlockKey(id, sub)));
  return Array.isArray(rec) && (rec.includes(id) || (withSub && rec.includes(unlockKey(id, sub))));
}

export class TechSet {
  /**
   * @param {{all?: boolean, researchDefs?: object, label?: string}} [opts]
   *   all = only `deny` filters (script sides, missions outside the campaign); researchDefs = stats.json research
   */
  constructor({ all = false, researchDefs = {}, label = '' } = {}) {
    this.all = Boolean(all);
    this.label = label;           // 'player' | 'ai' | 'script' (debugging)
    this.allow = makeLists();
    this.deny = makeLists();
    this.grantResearch = new Set(); // research completed at mission start (also always allowed)
    this.tier = 0;                  // granted research tier (Research.grantTier), 0 = none
    this.maxResearchTier = Infinity; // research of a higher tier is not offered
    this.researchDefs = researchDefs;
    this.digest = 0;
  }

  /**
   * May the team produce this item (Stats.canProduce kind / id / part kind)? The faction, requiresResearch and tier
   * checks of Stats still apply on top. Hot path: no allocation for structures / vehicles / research.
   */
  allows(kind, id, sub = null, unlocked = null) {
    const key = LIST_OF_KIND[kind];
    if (key === undefined) return true;
    if (this.deny[key].has(id, sub)) return false;
    if (this.all) return true;
    if (key === 'research') {
      if (this.grantResearch.has(id)) return true;
      if (!this.allow.research.has(id, null)) return false;
      const tier = this.researchDefs[id]?.tier;
      return !Number.isFinite(tier) || tier <= this.maxResearchTier;
    }
    return this.allow[key].has(id, sub) || inUnlocked(unlocked, kind, id, sub);
  }

  /**
   * Adds an unlocks-like object (campaign mission unlocks, action `tech`): lists, grantResearch, tier (max),
   * maxResearchTier (max). Returns this.
   */
  addUnlocks(u) {
    if (!isObj(u)) return this;
    for (const key of LIST_KEYS) for (const e of toList(u[key])) this.allow[key].add(e);
    for (const id of toList(u.grantResearch)) this.grantResearch.add(id);
    if (Number.isFinite(u.tier) && u.tier > this.tier) this.tier = u.tier;
    if (Number.isFinite(u.maxResearchTier)) {
      this.maxResearchTier = this.maxResearchTier === Infinity ? u.maxResearchTier : Math.max(this.maxResearchTier, u.maxResearchTier);
    }
    return this;
  }

  /** Adds techDeny entries (`{ structures, vehicles, parts, research }`). Returns this. */
  addDeny(d) {
    if (!isObj(d)) return this;
    for (const key of LIST_KEYS) for (const e of toList(d[key])) this.deny[key].add(e);
    return this;
  }

  /** Action `tech`: the allowed entries leave techDeny and join the allowlist */
  allowMore(a) {
    if (!isObj(a)) return this;
    for (const key of LIST_KEYS) for (const e of toList(a[key])) this.deny[key].remove(e);
    for (const id of toList(a.grantResearch)) this.deny.research.remove(id);
    return this.addUnlocks(a);
  }

  /** Research to complete at start / on `tech`: sorted by (tier, id) like StartResearch */
  grantOrder() {
    const defs = this.researchDefs;
    const tierOf = (id) => (Number.isFinite(defs[id]?.tier) ? defs[id].tier : 0);
    return [...this.grantResearch].sort((a, b) => tierOf(a) - tierOf(b) || byText(a, b));
  }

  /** Recomputes the digest (call after every change; setup / action time only) */
  rehash() {
    let h = 0x811c9dc5;
    const mix = (v) => { h = Math.imul(h ^ (v | 0), 0x01000193); };
    const text = (s) => { for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i)); mix(s.length); };
    mix(this.all ? 1 : 0);
    mix(this.tier);
    mix(this.maxResearchTier === Infinity ? -1 : this.maxResearchTier);
    for (const key of LIST_KEYS) {
      for (const e of this.allow[key].entries()) text(e);
      mix(-1);
      for (const e of this.deny[key].entries()) text(e);
      mix(-2);
    }
    for (const id of [...this.grantResearch].sort(byText)) text(id);
    this.digest = h | 0;
    return this;
  }

  /** State hash (Scenario.hashInto) */
  hashTech(mix) { mix(this.digest); }

  /** Plain copy for the console: { all, tier, maxResearchTier, allow: {…}, deny: {…}, grantResearch } */
  toJSON() {
    const lists = (l) => Object.fromEntries(LIST_KEYS.map((k) => [k, l[k].entries()]));
    return { label: this.label, all: this.all, tier: this.tier, maxResearchTier: this.maxResearchTier,
      allow: lists(this.allow), deny: lists(this.deny), grantResearch: [...this.grantResearch].sort(byText) };
  }
}

// ---------- building ----------

/** Validates ids of an unlocks / deny object against stats.json (warnings only) */
function checkIds(obj, stats, where, warnings) {
  if (!isObj(obj) || !stats) return;
  for (const key of LIST_KEYS) {
    const section = stats[STATS_SECTION[key]] ?? {};
    for (const e of toList(obj[key])) {
      if (e === WILDCARD) continue;
      const [id, sub] = String(e).split(SUB_SEPARATOR);
      if (!section[id]) warnings.push(`${where}.${key}: unknown id "${e}"`);
      else if (key === 'parts' && sub !== undefined && (!PART_KINDS.includes(sub) || !section[id][sub])) {
        warnings.push(`${where}.parts: unknown part kind "${e}"`);
      }
    }
  }
  for (const id of toList(obj.grantResearch)) if (!stats.research?.[id]) warnings.push(`${where}.grantResearch: unknown id "${id}"`);
}

/** Players' set: profile base + unlocks of missions 1..N, or unrestricted (null index); techDeny of the mission */
function playerSet(campaign, index, base, mission, stats) {
  const set = new TechSet({ all: index < 0, researchDefs: stats?.research ?? {}, label: 'player' });
  if (index >= 0) {
    set.addUnlocks(base);
    for (let i = 0; i <= index; i++) set.addUnlocks(campaign.missions[i]?.unlocks);
  }
  set.addDeny(mission?.techDeny);
  return set.rehash();
}

/** Seat 'ai' set: every structure / vehicle / part kind / research up to `tier` (per race), tier granted */
function tierSet(side, tier, stats) {
  const set = new TechSet({ researchDefs: stats?.research ?? {}, label: 'ai' });
  const race = side.race ?? null;
  const fits = (raw) => tierFor(raw?.requiresTier, race) <= tier;
  for (const [id, raw] of Object.entries(stats?.structures ?? {})) if (fits(raw)) set.allow.structures.add(id);
  for (const [id, raw] of Object.entries(stats?.vehicles ?? {})) if (fits(raw)) set.allow.vehicles.add(id);
  for (const [id, kinds] of Object.entries(stats?.parts ?? {})) {
    for (const kind of PART_KINDS) if (kinds?.[kind] && fits(kinds[kind])) set.allow.parts.add(`${id}${SUB_SEPARATOR}${kind}`);
  }
  for (const [id, raw] of Object.entries(stats?.research ?? {})) {
    if (!Number.isFinite(raw?.tier) || raw.tier <= tier) set.allow.research.add(id);
  }
  set.tier = tier;
  set.maxResearchTier = tier;
  const extra = isObj(side.tech) ? side.tech : {};
  for (const id of toList(extra.grantResearch)) set.grantResearch.add(id);
  set.addDeny(extra.deny);
  return set.rehash();
}

/** Default AI tier of the campaign profile (aiTier: highest `from` ≤ this mission in campaign order) */
function profileAiTier(profiles, profileId, campaign, missionId) {
  const list = profiles?.campaigns?.[profileId]?.aiTier;
  if (!Array.isArray(list) || !list.length) return null;
  const order = (campaign?.missions ?? []).map((m) => m.id);
  const at = order.indexOf(missionId);
  let best = null;
  let bestIndex = -1;
  for (const e of list) {
    if (!Number.isFinite(e?.tier)) continue;
    if (at < 0) { if (e.from === missionId) return e.tier; continue; } // mission outside the campaign: exact match only
    const i = order.indexOf(e.from);
    if (i >= 0 && i <= at && i > bestIndex) { best = e.tier; bestIndex = i; }
  }
  if (best === null && at < 0) best = list.find((e) => Number.isFinite(e?.tier))?.tier ?? null; // e.g. profile "test"
  return best;
}

const seatOf = (side) => side.seat ?? (side.controller === 'human' ? 'human' : side.controller === 'ai' ? 'ai' : 'script');

/**
 * Tech sets of all teams of a mission (call once when the mission is loaded; same result on every client).
 * @param {{campaign?: object, missionId?: string, mission: object, stats: object, profiles?: object}} args
 *   campaign = data/campaign/<id>.json (null for test missions), mission = validated MissionDef, stats = Stats.getStats(),
 *   profiles = data/campaign/profiles.json (profile base tech, aiTier defaults; optional)
 * @returns {{teams: TechSet[], warnings: string[]}}
 */
export function buildTech({ campaign = null, missionId = null, mission, stats, profiles = null } = {}) {
  const warnings = [];
  // pre-build the 'Set:kind' keys of every part (canProduce / allows then never build a string during the match)
  for (const [set, kinds] of Object.entries(stats?.parts ?? {})) for (const kind of PART_KINDS) if (kinds?.[kind]) unlockKey(set, kind);
  const id = missionId ?? mission?.id ?? null;
  const missions = Array.isArray(campaign?.missions) ? campaign.missions : [];
  const index = missions.findIndex((m) => m?.id === id);
  if (campaign && index < 0) warnings.push(`tech: mission "${id}" is not in campaign "${campaign.id}" – players unrestricted`);
  const profileId = campaign?.difficultyProfile ?? null; // no campaign (debug test mission): no profile defaults
  const base = profiles?.campaigns?.[profileId]?.base ?? null;
  checkIds(base, stats, 'profile.base', warnings);
  for (let i = 0; i <= index; i++) checkIds(missions[i]?.unlocks, stats, `${missions[i]?.id}.unlocks`, warnings);
  checkIds(mission?.techDeny, stats, 'techDeny', warnings);

  const reference = playerSet(campaign, index, base, mission, stats);
  const defaultAiTier = profileAiTier(profiles, profileId, campaign, id) ?? (reference.tier || null);
  const teams = [];
  (mission?.sides ?? []).forEach((side, i) => {
    const team = Number.isInteger(side.team) ? side.team : i;
    const seat = seatOf(side);
    if (seat === 'human') teams[team] = playerSet(campaign, index, base, mission, stats);
    else if (seat === 'ai') {
      const tier = Number.isFinite(side.tech?.tier) ? side.tech.tier : defaultAiTier;
      if (tier === null) teams[team] = new TechSet({ all: true, researchDefs: stats?.research ?? {}, label: 'ai' }).addDeny(side.tech?.deny).rehash();
      else teams[team] = tierSet(side, Math.max(BASE_TIER, tier), stats);
      checkIds(side.tech?.deny, stats, `sides[${i}].tech.deny`, warnings);
    } else teams[team] = new TechSet({ all: true, researchDefs: stats?.research ?? {}, label: 'script' }).rehash();
  });
  for (let t = 0; t < teams.length; t++) teams[t] ??= null;
  return { teams, warnings };
}

// ---------- match ----------

/** Research of the set at start / after `tech`: completes grantResearch (stable order), grants the tier */
function applyGrants(research, team, set) {
  if (!research) return;
  for (const id of set.grantOrder()) research.complete(team, id);
  if (set.tier > 0) research.grantTier(team, set.tier);
}

/**
 * Installs the tech sets of the mission: Stats context (canProduce / tierLocked for menu, production, research, AI)
 * and the granted research / tier. Call once after Research exists, before the first tick (Scenario constructor).
 * Scenario.dispose clears the context (setScenarioContext(null)).
 * @param {object} world
 * @param {(TechSet|null)[]} techSets  index = team
 */
export function installTech(world, techSets) {
  const sets = Array.isArray(techSets) ? techSets : [];
  const unlocks = world.research?.unlocks ?? world.production?.unlocks ?? [];
  installed.set(world, sets);
  setScenarioContext(
    (team, kind, id, sub) => { const set = sets[team]; return !set || set.allows(kind, id, sub, unlocks[team]); },
    (unlocked) => unlocks.indexOf(unlocked),
  );
  for (let team = 0; team < sets.length; team++) if (sets[team]) applyGrants(world.research, team, sets[team]);
}

/**
 * Action `tech`: the team may produce more (an unlocks-like object; lifts techDeny of the listed entries).
 * grantResearch is completed and tier granted at once. No effect before installTech.
 */
export function allowTech(world, team, allow) {
  const set = installed.get(world)?.[team];
  if (!set || !isObj(allow)) return;
  set.allowMore(allow).rehash();
  if (allow.grantResearch !== undefined || allow.tier !== undefined) applyGrants(world.research, team, set);
}

/** Ends the mission's tech filter: forgets the sets of `world` and clears the Stats context (Scenario.dispose) */
export function uninstallTech(world) {
  if (world) installed.delete(world);
  setScenarioContext(null);
}

/** Tech set of a team in a match (UI / console), or null */
export function techOf(world, team) { return installed.get(world)?.[team] ?? null; }
