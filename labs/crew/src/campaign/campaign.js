// STEEL MEN: Crew - mercenary campaign data (block C91): data/campaign.json made valid. Pure and deterministic: no I/O, no DOM,
// no random, no clock. The code knows kinds of things only (CAMPAIGN_EFFECT_KEYS, CAMPAIGN_CONDITIONS); every id is data.
//
//   const data = cleanCampaign(raw, { catalog, arenas, portraits });
//     catalog   = the part catalog (src/loadout/catalog.js buildCatalog) or null: then parts / factions are checked in shape only
//     arenas    = Set / array of the arena ids that exist (data/arenas/<id>.json) or null: then arenas are checked in shape only
//     portraits = the portrait catalog (src/portraits/catalog.js) or null: then rewards are checked in shape only
//   -> { version, characters: { id: character }, characterList, chapters: [chapter], chapterIndex, missions: [mission],
//        missionIndex, choices: { id: choice }, finale: { reward }, ending: { id, options: [id] } | null, problems: [text] }
//   character = { id, portrait, image, faction, protected }       image = 'data/image/characters/<portrait>.jpg' | null
//   chapter   = { id, index, faction, client, reward, missions: [missionId] }
//   mission   = { id, index, chapter, arena, variant, client, mech, conditions, objectives, choice, bad, problems }
//               mech = { faction, legs, torso, armL, armR, mixed } | null (on foot); choice = choice id | null;
//               bad = something it names does not exist (the mission cannot be played; the campaign still runs)
//   choice    = { id, mission, options: [{ id, effects: [effect] | null, variants: [[effect]] | null }] }
//   effect    = { key, min, max, delay, missions }
// Like the old cleanMissions: a broken mission is reported (problems) and marked bad, a broken character / chapter is dropped,
// nothing throws.
import { CAMPAIGN_CONDITIONS, CAMPAIGN_DATA, CAMPAIGN_EFFECT_KEYS, CAMPAIGN_LIMITS as L, CAMPAIGN_PORTRAIT } from '../config/campaign.js';
import { LOADOUT_SLOTS, PROGRESS_LIMITS, SLOT_SECTION } from '../config/loadout.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validId = (v) => typeof v === 'string' && L.idPattern.test(v);
const validKey = (v) => typeof v === 'string' && L.keyPattern.test(v);
const validPortrait = (v) => typeof v === 'string' && L.portraitPattern.test(v);
const validFactionShape = (v) => typeof v === 'string' && PROGRESS_LIMITS.factionPattern.test(v);
const validPartShape = (v) => typeof v === 'string' && PROGRESS_LIMITS.idPattern.test(v);

/** Image path of a character portrait id (from the project root) */
export const characterImagePath = (portrait) => (validPortrait(portrait) ? CAMPAIGN_DATA.characterImage.replace('{id}', portrait) : null);

/** Empty data (no campaign) */
export function emptyCampaignData() {
  return { version: CAMPAIGN_DATA.version, characters: {}, characterList: [], chapters: [], chapterIndex: {}, missions: [], missionIndex: {},
    choices: {}, finale: { reward: null }, ending: null, problems: [] };
}

/** Is the faction known? (catalog: its factions; none: the shape) */
const knownFaction = (catalog, f) => validFactionShape(f) && (!catalog || Object.hasOwn(catalog.factions ?? {}, f));

/** A portrait reward checked against the portrait catalog (must be set `campaign`); null = none / bad (problem line) */
function cleanReward(v, portraits, where, problems) {
  if (v === null || v === undefined) return null;
  if (!validPortrait(v)) { problems.push(`${where}: bad reward`); return null; }
  if (portraits) {
    const item = Object.hasOwn(portraits.items ?? {}, v) ? portraits.items[v] : null;
    if (!item) { problems.push(`${where}: reward portrait "${v}" unknown`); return null; }
    if (item.set !== CAMPAIGN_PORTRAIT.set) { problems.push(`${where}: reward portrait "${v}" is not of set ${CAMPAIGN_PORTRAIT.set}`); return null; }
  }
  return v;
}

/** Unique valid keys of a list (at most max); anything else = a problem line */
function keyList(v, max, where, problems) {
  if (v === undefined) return [];
  if (!Array.isArray(v)) { problems.push(`${where}: not a list`); return []; }
  const out = [];
  for (const k of v) {
    if (!validKey(k) || out.includes(k)) { problems.push(`${where}: bad entry "${k}"`); continue; }
    if (out.length >= max) { problems.push(`${where}: too many`); break; }
    out.push(k);
  }
  return out;
}

/** One effect or a problem text */
function cleanEffect(e) {
  if (!isObject(e)) return 'effect: not an object';
  if (!CAMPAIGN_EFFECT_KEYS.includes(e.key)) return `effect: unknown key "${e.key}"`;
  const { min, max } = e;
  const R = L.effectValue;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max || min < R.min || max > R.max) return `effect ${e.key}: bad range`;
  const delay = e.delay === undefined ? 0 : e.delay;
  if (!Number.isInteger(delay) || delay < 0) return `effect ${e.key}: bad delay`;
  if (!Number.isInteger(e.missions) || e.missions < 1) return `effect ${e.key}: bad missions`;
  if (delay + e.missions > L.maxAhead) return `effect ${e.key}: reaches more than ${L.maxAhead} missions ahead`;
  return { key: e.key, min, max, delay, missions: e.missions };
}

/** A list of effects or a problem text */
function cleanEffects(list) {
  if (!Array.isArray(list)) return 'effects: not a list';
  if (list.length > L.maxEffects) return 'effects: too many';
  const out = [];
  for (const e of list) {
    const c = cleanEffect(e);
    if (typeof c === 'string') return c;
    out.push(c);
  }
  return out;
}

/** A mission's choice or a problem text */
function cleanChoice(c, taken) {
  if (!isObject(c) || !validId(c.id)) return 'choice: bad id';
  if (taken.has(c.id)) return `choice ${c.id}: id used twice`;
  const opts = Array.isArray(c.options) ? c.options : [];
  if (opts.length < 2 || opts.length > L.maxOptions) return `choice ${c.id}: needs 2..${L.maxOptions} options`;
  const options = [];
  for (const o of opts) {
    if (!isObject(o) || !validId(o.id) || options.some((x) => x.id === o.id)) return `choice ${c.id}: bad option`;
    if (o.variants !== undefined) {
      if (!Array.isArray(o.variants) || o.variants.length < 1 || o.variants.length > L.maxVariants) return `choice ${c.id}.${o.id}: bad variants`;
      const variants = [];
      for (const v of o.variants) {
        const effects = cleanEffects(v);
        if (typeof effects === 'string') return `choice ${c.id}.${o.id}: ${effects}`;
        variants.push(effects);
      }
      options.push({ id: o.id, effects: null, variants });
    } else {
      const effects = cleanEffects(o.effects ?? []);
      if (typeof effects === 'string') return `choice ${c.id}.${o.id}: ${effects}`;
      options.push({ id: o.id, effects, variants: null });
    }
  }
  return { id: c.id, options };
}

/** The employer's mech checked (catalog: parts exist, fit their slot and the faction unless `mixed`) -> { mech, problems }
 *  [C92] exported: the loadout mechs of a mission script (src/campaign/mission.js) are checked the same way */
export function cleanMech(m, catalog) {
  const problems = [];
  if (m === null) return { mech: null, problems };
  if (!isObject(m)) return { mech: null, problems: ['mech: not an object'] };
  if (!knownFaction(catalog, m.faction)) problems.push(`mech: unknown faction "${m.faction}"`);
  const mech = { faction: m.faction, mixed: m.mixed === true };
  for (const slot of LOADOUT_SLOTS) {
    const id = m[slot];
    mech[slot] = id;
    if (!validPartShape(id)) { problems.push(`mech ${slot}: bad part id`); continue; }
    if (!catalog) continue;
    const part = Object.hasOwn(catalog.parts ?? {}, id) ? catalog.parts[id] : null;
    if (!part) { problems.push(`mech ${slot}: unknown part "${id}"`); continue; }
    if (part.section !== SLOT_SECTION[slot]) problems.push(`mech ${slot}: "${id}" is a ${part.section} part`);
    else if (!mech.mixed && part.factions !== null && !part.factions.includes(m.faction)) problems.push(`mech ${slot}: "${id}" is not a part of faction ${m.faction}`);
  }
  return { mech, problems };
}

/**
 * data/campaign.json (parsed) made valid; see the head of this file.
 * @param {object} raw
 * @param {{ catalog?: object|null, arenas?: Iterable<string>|null, portraits?: object|null }} [ctx]
 */
export function cleanCampaign(raw, { catalog = null, arenas = null, portraits = null } = {}) {
  const out = emptyCampaignData();
  const P = out.problems;
  if (!isObject(raw)) { P.push('campaign: no data'); return out; }
  if (Number.isInteger(raw.version)) {
    out.version = raw.version;
    if (raw.version > CAMPAIGN_DATA.version) P.push(`campaign: data version ${raw.version} is newer than ${CAMPAIGN_DATA.version}`);
  }
  const arenaSet = arenas ? new Set(arenas) : null;

  // characters
  for (const c of (Array.isArray(raw.characters) ? raw.characters : []).slice(0, L.maxCharacters)) {
    if (!isObject(c) || !validId(c.id) || Object.hasOwn(out.characters, c.id)) { P.push(`character "${c?.id}": bad or repeated id`); continue; }
    if (c.portrait !== null && c.portrait !== undefined && !validPortrait(c.portrait)) { P.push(`character ${c.id}: bad portrait`); continue; }
    if (c.faction !== null && c.faction !== undefined && !knownFaction(catalog, c.faction)) { P.push(`character ${c.id}: unknown faction "${c.faction}"`); continue; }
    const portrait = c.portrait ?? null;
    const ch = Object.freeze({ id: c.id, portrait, image: characterImagePath(portrait), faction: c.faction ?? null, protected: c.protected === true });
    out.characters[c.id] = ch;
    out.characterList.push(ch);
  }
  const knownCharacter = (id) => typeof id === 'string' && Object.hasOwn(out.characters, id);

  // chapters
  for (const c of (Array.isArray(raw.chapters) ? raw.chapters : []).slice(0, L.maxChapters)) {
    if (!isObject(c) || !validId(c.id) || Object.hasOwn(out.chapterIndex, c.id)) { P.push(`chapter "${c?.id}": bad or repeated id`); continue; }
    if (!knownFaction(catalog, c.faction)) P.push(`chapter ${c.id}: unknown faction "${c.faction}"`);
    if (!knownCharacter(c.client)) P.push(`chapter ${c.id}: unknown client "${c.client}"`);
    out.chapterIndex[c.id] = out.chapters.length;
    out.chapters.push({ id: c.id, index: out.chapters.length, faction: validFactionShape(c.faction) ? c.faction : null,
      client: knownCharacter(c.client) ? c.client : null, reward: cleanReward(c.reward, portraits, `chapter ${c.id}`, P), missions: [] });
  }
  out.finale = { reward: cleanReward(raw.finale?.reward, portraits, 'finale', P) };

  // missions (data order = play order; the chapters' missions in a row)
  const takenChoices = new Set();
  let lastChapter = -1;
  for (const m of (Array.isArray(raw.missions) ? raw.missions : []).slice(0, L.maxMissions)) {
    if (!isObject(m) || !validId(m.id) || Object.hasOwn(out.missionIndex, m.id)) { P.push(`mission "${m?.id}": bad or repeated id`); continue; }
    if (!Object.hasOwn(out.chapterIndex, m.chapter)) { P.push(`mission ${m.id}: unknown chapter "${m.chapter}" (dropped)`); continue; }
    const chapter = out.chapters[out.chapterIndex[m.chapter]];
    if (chapter.index < lastChapter) P.push(`mission ${m.id}: chapter ${m.chapter} out of order`);
    lastChapter = Math.max(lastChapter, chapter.index);
    const problems = [];
    let bad = false;
    const fail = (text) => { problems.push(text); bad = true; };
    // arena
    if (!validId(m.arena)) fail('bad arena id');
    else if (arenaSet && !arenaSet.has(m.arena)) fail(`unknown arena "${m.arena}"`);
    // variant (descriptive until K3)
    let variant = null;
    if (m.variant !== undefined && m.variant !== null) { if (validKey(m.variant)) variant = m.variant; else problems.push('bad variant'); }
    // client: missing = the chapter's, null = nobody
    let client = chapter.client;
    if (m.client === null) client = null;
    else if (m.client !== undefined) { if (knownCharacter(m.client)) client = m.client; else fail(`unknown client "${m.client}"`); }
    if (m.client === undefined && !chapter.client) fail('no known client (chapter)');
    // mech
    const { mech, problems: mechProblems } = cleanMech(m.mech === undefined ? null : m.mech, catalog);
    for (const p of mechProblems) fail(p);
    // conditions / objectives (descriptive until K3)
    const conditions = keyList(m.conditions, L.maxConditions, 'conditions', problems);
    for (const c of conditions) if (!CAMPAIGN_CONDITIONS.includes(c)) problems.push(`unknown condition "${c}"`);
    const objectives = keyList(m.objectives, L.maxObjectives, 'objectives', problems);
    // choice
    let choice = null;
    if (m.choice !== undefined && m.choice !== null) {
      const c = cleanChoice(m.choice, takenChoices);
      if (typeof c === 'string') fail(c);
      else {
        takenChoices.add(c.id);
        out.choices[c.id] = { ...c, mission: m.id };
        choice = c.id;
      }
    }
    const mission = { id: m.id, index: out.missions.length, chapter: chapter.id, arena: validId(m.arena) ? m.arena : null, variant, client, mech,
      conditions, objectives, choice, bad, problems };
    for (const p of problems) P.push(`mission ${m.id}: ${p}`);
    out.missionIndex[m.id] = out.missions.length;
    out.missions.push(mission);
    chapter.missions.push(m.id);
  }
  for (const c of out.chapters) if (c.missions.length === 0) P.push(`chapter ${c.id}: no missions`);

  // the last choice after the final mission (cutscene only)
  if (raw.ending !== undefined && raw.ending !== null) {
    const opts = Array.isArray(raw.ending?.options) ? raw.ending.options.map((o) => o?.id) : [];
    if (!validId(raw.ending?.id) || opts.length < 2 || opts.length > L.maxOptions || !opts.every(validId) || new Set(opts).size !== opts.length) P.push('ending: bad');
    else out.ending = { id: raw.ending.id, options: opts };
  }
  return out;
}

/** Mission of an id (own keys only) or null */
export const getMission = (data, id) => (data && typeof id === 'string' && Object.hasOwn(data.missionIndex, id) ? data.missions[data.missionIndex[id]] : null);
/** Chapter of an id or null */
export const getChapter = (data, id) => (data && typeof id === 'string' && Object.hasOwn(data.chapterIndex, id) ? data.chapters[data.chapterIndex[id]] : null);
/** Character of an id or null */
export const getCharacter = (data, id) => (data && typeof id === 'string' && Object.hasOwn(data.characters, id) ? data.characters[id] : null);

/** The chapter that gives a reward portrait: its id, CAMPAIGN_PORTRAIT.finale for the finale's, null = not a campaign reward */
export function rewardSource(data, portraitId) {
  if (!data || typeof portraitId !== 'string') return null;
  const ch = data.chapters.find((c) => c.reward === portraitId);
  if (ch) return ch.id;
  return data.finale.reward === portraitId ? CAMPAIGN_PORTRAIT.finale : null;
}
