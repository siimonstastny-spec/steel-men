// STEEL MEN: Crew - network match setup (block C7): lobby slots -> simulation match + which mech belongs to whom,
// the start payload (seed, arena, mode, slots) and its validation on the client, and a fingerprint of the game data
// (host and clients must run the same balance.json / arena, otherwise their views would disagree).
// Pure (no I/O, no DOM): runs on the host, the clients and a future dedicated server.
//
// Slots 1..NET_LOBBY.slots: 1..teamSlots = team A, the rest = team B. Per team only the first `sizes[team]` slots are
// active; an active slot without a player is a bot.
//
// Phase B (team simulation, block C4b): a team match through resolveMatch(..., { mechs }) - 1 v 1 up to 4 v 4 (the
// mode's maxTeamSize and the arena's teamSpawns). Mech order: the host's slot first (mech 0 = sim.player = the host's
// view, sim.result from its side), then the other active slots in slot order. A mech's spawn = its slot within the
// team, so a player keeps the same start point from round to round. Every mech is marked ai: the host gives each a
// SlotBrain that decides who drives it (player, remote client or the AI).

//
// Workshop loadouts (block C7c): every player brings its active loadout (lobby presence). At start the host checks
// each one (shape + validateLoadout with its own catalog; ownership cannot be checked over the network) and puts
// the accepted ones into the start payload (mechs[i].loadout, null = the mode's default mech; bots always null).
// Every peer then builds the same balance patch from the payload with its own catalog (loadoutBalance: mech id of
// mech i = NET_LOADOUT.mechIdPrefix + i) and the data fingerprint is taken over the PATCHED balance, so a peer whose
// catalog builds a different mech fails the fingerprint check instead of simulating something else.
//
// Free for all and bots (block C20): the lobby state carries `format` ('teams' | 'ffa' = the mode's format, see
// modeLimits), `players` (free for all: slots 1..players are active, no teams) and `bots` (false = free active slots
// stay empty: only the humans play, min. 2 in a free for all, min. 1 per team). In a free for all mech i is team i and
// starts at arena.ffaSpawns[i] (mech order, so few players get the best-separated first pairs). Missing format / bots
// = teams with bots (older callers).
//
// Pilots (block C16, protocol v11): every player brings its pilot { name, level, skills } (lobby presence). The host checks it
// (acceptPilot: shape, level cap, validateSkills) and puts it into the start payload (mechs[i].pilot); the lobby state's
// `pilotBonus` (host option "no pilot bonuses" = false) decides whether the skills become pilotMods of the mech entries.
// Every peer re-checks the pilots with its own progression data (startBalance) - the fingerprint covers the result.
// [C87] The pilot also carries its portrait id (mechs[i].pilot.portrait, '' = none): looks only, an optional JSON field (older
// peers ignore it; the binary protocol / NET_QUANT.version are unchanged); acceptPilot drops it, so the balance never sees it.
//
// Co-op / Defense (block C26): format 'coop' is a slot list like the free for all (slots 1..players active, no teams,
// `players` 1..maxMechs of the mode and the arena's coopSpawns), but every mech is team 0 and starts at
// arena.coopSpawns[i] (mech order). Bots off: at least one human (the host).

import { resolveMatch, modeLimits, MATCH_FORMAT, MATCH_TEAMS, FFA_MIN_MECHS, COOP_MIN_MECHS, RANDOM_ARENA } from '../sim/match.js';
import { NET_LOBBY, NET_QUANT, NET_LIMITS, NET, NET_LOADOUT } from '../config/net.js';
import { ARENA_SPAWN } from '../config/arena.js';   // [C27] maxPerZone (lobby limits of arenas with spawn zones)
import { zoneCount } from '../sim/spawnZones.js';
import { LOADOUT_SLOTS } from '../config/loadout.js';
import { validateLoadout } from '../loadout/loadout.js';
import { buildBalancePatch, mergeBalancePatch, pilotEntryMods, withPilotCopy } from '../loadout/convert.js';
import { cleanId, cleanInt, cleanName, cleanPeerId, plainObject } from './security.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';   // [C18] cosmetics travel with the loadout (looks only)
import { repairCosmetics } from '../cosmetics/loadout.js';
import { PILOT_LIMITS } from '../config/pilots.js';                // [C16] pilot skills in the lobby
import { cleanPortraitId } from '../portraits/shape.js';           // [C87] pilot portrait id (looks only)
import { cleanPaintId } from '../cosmetics/paints.js';             // [C136] mech paint id (looks only)
import { PROGRESSION_LIMITS } from '../config/progression.js';
import { validateSkills } from '../progression/skills.js';
import { STEELFRONT_SETUP } from '../config/steelfront.js';   // [C123] start kit mech ids (re-export in src/config.js: coordinator)
import { SF_TEAMS } from '../sim/steelfrontWorld.js';
import { LOADOUT_IDS } from '../config/loadout.js';                 // [C126] the bash weapon of a shield arm
import { partsFor, tierFor } from '../loadout/catalog.js';         // [C126] the assembly's offer per faction
import { SHOP_SECTIONS, shopItemPrice } from '../sim/steelfrontShop.js';   // [C126]; [C145] shield arm price

/**
 * [C16] Pilot from the network (presence / start payload): { name, level, skills } or null (not an object). name = security.js
 * cleanName (may be ''), level = integer 1..PROGRESSION_LIMITS.maxLevelCap (garbage = 1; the data's maxLevel is applied by
 * validateSkills), skills = { id: rank } with at most PILOT_LIMITS.maxSkills entries of valid ids and whole ranks
 * 1..maxSkillLevel - garbage entries are dropped, never the player. Self-reported (P2P: XP cannot be proven): the level only
 * caps the points (validateSkills), the bonus per point is small by design.
 */
export function cleanNetPilot(v) {
  if (!plainObject(v)) return null;
  const skills = {};
  if (plainObject(v.skills)) {
    let n = 0;
    for (const [id, rank] of Object.entries(v.skills)) {
      if (n >= PILOT_LIMITS.maxSkills) break;
      if (!PILOT_LIMITS.skillIdPattern.test(id) || !Number.isInteger(rank) || rank < 1 || rank > PILOT_LIMITS.maxSkillLevel) continue;
      skills[id] = rank;
      n++;
    }
  }
  // [C87] + portrait id only when valid (no key = none / bad shape: a silhouette); looks only - acceptPilot drops it, so it never
  // reaches the balance
  const portrait = cleanPortraitId(v.portrait);
  const paint = cleanPaintId(v.paint);   // [C136] + mech paint id in shape (unknown to the palette = its default when drawn)
  return { name: cleanName(v.name), level: cleanInt(v.level, 1, PROGRESSION_LIMITS.maxLevelCap, 1), skills, ...(portrait ? { portrait } : {}),
    ...(paint ? { paint } : {}) };
}

/** [C87] An accepted pilot + the portrait id of its raw (presence) pilot when valid (no key without one); null stays null.
 *  [C136] + the paint id the same way (looks only, like the portrait: acceptPilot drops it, the balance never sees it) */
function withPortrait(pilot, raw) {
  const portrait = pilot ? cleanPortraitId(raw?.portrait) : '';
  const paint = pilot ? cleanPaintId(raw?.paint) : null;
  return portrait || paint ? { ...pilot, ...(portrait ? { portrait } : {}), ...(paint ? { paint } : {}) } : pilot;
}

/** [C16] A network pilot checked against the progression data: level capped at maxLevel, invalid points dropped; null = none */
export function acceptPilot(progression, raw) {
  const p = cleanNetPilot(raw);
  if (!p) return null;
  if (!progression) return { name: p.name, level: p.level, skills: p.skills };   // [C87] never the portrait (looks only)
  const level = Math.min(p.level, progression.levels?.maxLevel ?? p.level);
  return { name: p.name, level, skills: validateSkills(progression, level, p.skills).skills };
}

/** [C16] Do the pilots' skill bonuses apply in this lobby state / start payload? (host option "no pilot bonuses"; missing = yes) */
export const pilotBonusOn = (st) => st?.pilotBonus !== false;

/** [C78] The Defense match options a lobby state / start payload carries (host's check boxes); missing = on (UI default) */
export const DEFENSE_OPTION_KEYS = Object.freeze(['defenseBuild', 'defenseDeathWipe', 'defenseRespawnBetweenWaves']);

/**
 * [C74 / C78] The Defense match options of a lobby state / start payload as resolveMatch options: every key of
 * DEFENSE_OPTION_KEYS, missing / not false = on (the user's default; resolveMatch alone would keep the two C78 options off)
 */
export function defenseOptionsOf(st) {
  return { defenseBuild: st?.defenseBuild !== false, defenseDeathWipe: st?.defenseDeathWipe !== false,
    defenseRespawnBetweenWaves: st?.defenseRespawnBetweenWaves !== false };
}

const LOADOUT_ID_RE = /^[A-Za-z0-9_.-]+$/;
const loadoutId = (v) => (typeof v === 'string' && v.length > 0 && v.length <= NET_LOADOUT.maxIdLength
  && LOADOUT_ID_RE.test(v) ? v : null);

/** Loadout from the network (presence / start payload): { faction, legs, torso, armL, armR, cosmetics? } of clean ids, or null.
 *  [C18] cosmetics { slot: id } (looks only) are kept in form: valid ids, at most one item per slot; garbage cosmetics are dropped
 *  without refusing the loadout. Unknown items are dropped against the cosmetics catalog (netCosmetics); ownership is not checked
 *  over the network (P2P, looks only). The balance patch never reads them, so the data fingerprint does not change. */
export function cleanNetLoadout(v) {
  if (!plainObject(v)) return null;
  const out = { faction: loadoutId(v.faction) };
  if (!out.faction) return null;
  for (const slot of LOADOUT_SLOTS) {
    const id = loadoutId(v[slot]);
    if (!id) return null;
    out[slot] = id;
  }
  const cosmetics = cleanCosmeticsShape(v.cosmetics);
  if (cosmetics) out.cosmetics = cosmetics;
  return out;
}

/** Balance mech id of the loadout of mech i */
export const netMechId = (i) => `${NET_LOADOUT.mechIdPrefix}${i}`;

/** [C67] Balance mech id of saved loadout k (1..maxChoices) of mech i (team deathmatch choices) */
export const choiceMechId = (i, k) => `${netMechId(i)}${NET_LOADOUT.choiceSeparator}${k}`;

/**
 * [C67] Saved loadouts from the network (presence `loadouts`, start mechs[i].loadouts): up to NET_LOADOUT.maxChoices
 * clean shapes (cleanNetLoadout), garbage entries dropped; not an array = [].
 */
export function cleanNetLoadouts(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (let i = 0; i < v.length && out.length < NET_LOADOUT.maxChoices; i++) {
    const l = cleanNetLoadout(v[i]);
    if (l) out.push(l);
  }
  return out;
}

/** [C67] Is the mode a team deathmatch (reinforcements: every player brings its saved loadouts)? */
export const isTdmMode = (balance, mode) => modeLimits(balance, mode)?.tdm === true;

/**
 * [C18] Who wears what in a network match: { <balance mech id>: { slot: id } } from a validated start payload (every peer, the
 * host included). Only mechs whose loadout was accepted (they run as netMechId(i)); bots wear nothing. With `cosmeticCatalog`
 * items that are unknown, of another slot or of another faction are dropped. Pure: hand the result to setMatchCosmetics
 * (src/cosmetics/matchCosmetics.js) right before the arena starts.
 */
export function netCosmetics(start, cosmeticCatalog = null) {
  const out = {};
  const wear = (id, l) => {
    if (!l?.cosmetics) return;
    const c = cosmeticCatalog ? repairCosmetics(cosmeticCatalog, l.cosmetics, { faction: l.faction }).cosmetics : cleanCosmeticsShape(l.cosmetics);
    if (c) out[id] = c;
  };
  for (const [i, m] of (start?.mechs ?? []).entries()) {
    wear(netMechId(i), m?.loadout);
    // [C67] team deathmatch: every accepted saved loadout wears its own (choice ids as startBalance builds them; review S5)
    if (Array.isArray(m?.loadouts)) m.loadouts.forEach((l, k) => wear(choiceMechId(i, k + 1), l));
  }
  return out;
}

/**
 * A loadout as the match uses it: clean shape + valid in the catalog, else null (= the mode's default mech). Own keys
 * only: an id like 'constructor' / '__proto__' must not reach the catalog's plain objects (it would pass validation
 * and crash the conversion).
 */
export function acceptLoadout(catalog, raw) {
  const l = cleanNetLoadout(raw);
  if (!l || !catalog || !Object.hasOwn(catalog.factions, l.faction)) return null;
  for (const slot of LOADOUT_SLOTS) if (!Object.hasOwn(catalog.parts, l[slot])) return null;
  return validateLoadout(catalog, l).ok ? l : null;
}

/**
 * Balance of a network match: the base balance + the mechs of the loadouts (loadouts[i] = loadout of mech i or null).
 * Same base balance + catalog + loadouts = the same result on every peer.
 * [C16] pilots[i] = pilot of mech i ({ level, skills } | null) + progression (cleaned data/progression.json): the mech entry of an
 * accepted loadout gets the pilot's pilotMods (convert.js buildBalancePatch). pilots = null (option "no pilot bonuses") or no
 * progression = no bonuses. A human without an accepted loadout gets its bonus through withDefaultPilotMechs (planMatch,
 * startBalance); bots never.
 * [C67] choices[i] = saved loadouts of mech i (team deathmatch; null / [] = none): each accepted one becomes
 * choiceMechId(i, k) (k = 1.. in list order, rejected ones leave no gap), with the same pilot bonus.
 * @returns {{ balance: object, mechIds: (string|null)[], choiceIds: string[][] }}  mechIds[i] = balance mech id of mech
 *   i, null = default; choiceIds[i] = balance mech ids of its accepted saved loadouts
 */
export function loadoutBalance(balance, catalog, loadouts, pilots = null, progression = null, choices = null) {
  const entries = [];
  const choiceIds = loadouts.map(() => []);
  const choiceSrc = loadouts.map(() => []);   // [C67] index into choices[i] of each choice id (review S4)
  if (catalog) {
    for (let i = 0; i < loadouts.length; i++) {
      const pilot = pilots && progression ? acceptPilot(progression, pilots[i]) : null;
      const add = (id, raw) => {
        const l = acceptLoadout(catalog, raw);
        if (!l) return false;
        entries.push(pilot ? { id, loadout: l, pilot } : { id, loadout: l });
        return true;
      };
      add(netMechId(i), loadouts[i]);
      const list = Array.isArray(choices?.[i]) ? choices[i] : [];
      for (let k = 0; k < list.length && choiceIds[i].length < NET_LOADOUT.maxChoices; k++) {
        const id = choiceMechId(i, choiceIds[i].length + 1);
        if (add(id, list[k])) { choiceIds[i].push(id); choiceSrc[i].push(k); }
      }
    }
  }
  if (entries.length === 0) return { balance, mechIds: loadouts.map(() => null), choiceIds, choiceSrc };
  const { patch } = buildBalancePatch(catalog, entries, progression);
  return {
    balance: mergeBalancePatch(balance, patch),
    mechIds: loadouts.map((_, i) => (patch.mechs[netMechId(i)] ? netMechId(i) : null)),
    choiceIds: choiceIds.map((ids) => ids.filter((id) => patch.mechs[id])),
    choiceSrc: choiceSrc.map((src, i) => src.filter((_, k) => patch.mechs[choiceIds[i][k]])),
  };
}

/** [C123] Balance mech id of Steelfront team t's start kit */
export const steelfrontKitId = (t) => `${STEELFRONT_SETUP.kitMechPrefix}${t}`;

/**
 * [C123] Steelfront start kit: every mech of team t (humans and bots) plays the same basic loadout - data/steelfront.json
 * startKit.default with the slots of startKit.byFaction[faction] over it, with the team's faction (factions[t] ?? factions.default[t]) - built from
 * the catalog into the balance as steelfrontKitId(t). `balance` must carry balance.steelfront (the mode's data, joined by the
 * caller). Same balance + catalog + factions = the same result on every peer (the data fingerprint covers it).
 * No catalog / no kit / a kit the catalog refuses = that team keeps the mode's default mech (teamMechs[t] null).
 * @returns {{ balance: object, teamMechs: (string|null)[] }}  teamMechs = resolveMatch options.teamMechs
 */
export function steelfrontKit(balance, catalog, factions = null) {
  const sf = balance?.steelfront;
  const teamMechs = new Array(SF_TEAMS).fill(null);
  if (!catalog || !plainObject(sf?.startKit)) return { balance, teamMechs };
  const entries = [];
  for (let t = 0; t < SF_TEAMS; t++) {
    const raw = steelfrontKitLoadout(sf, t, factions);
    const l = raw ? acceptLoadout(catalog, raw) : null;
    if (l) entries.push({ id: steelfrontKitId(t), loadout: l });
  }
  if (entries.length === 0) return { balance, teamMechs };
  const { patch } = buildBalancePatch(catalog, entries);
  for (let t = 0; t < SF_TEAMS; t++) if (patch.mechs[steelfrontKitId(t)]) teamMechs[t] = steelfrontKitId(t);
  // [C126] the assembly's offer as plain data (balance.steelfront.shop.items / .catalog, src/sim/steelfrontShop.js): part
  // of the balance, so the data fingerprint covers it on host and clients; every weapon a shop part can bring joins the
  // balance weapons (the simulation prepares and caps them with the world's weapons, never later)
  const shop = steelfrontShopData(sf, catalog, factions);
  if (shop) {
    Object.assign(patch.weapons, shop.weapons);
    const merged = mergeBalancePatch(balance, patch);
    return { balance: { ...merged, steelfront: { ...sf, shop: shop.shop } }, teamMechs };
  }
  return { balance: mergeBalancePatch(balance, patch), teamMechs };
}

/** [C126] Faction of Steelfront team t (match factions, else data/steelfront.json factions.default) */
export function steelfrontFaction(sf, t, factions = null) {
  const defaults = Array.isArray(sf?.factions?.default) ? sf.factions.default : [];
  const f = (Array.isArray(factions) ? factions[t] : null) ?? defaults[t];
  return typeof f === 'string' ? f : null;
}

/**
 * [C126] The assembly's offer of a Steelfront match (pure; the same on every peer): for the factions of both teams the parts of
 * the workshop catalog they can mount, with slot section, tier (tierFor; basic = 0) and price (catalog price x
 * shop.priceScale x shop.tierFactor[tier], rounded to shop.priceRound, at least shop.tierMin[tier]; basic = 0), sorted by section (legs, torso, arm), tier, price, id - the item
 * index travels on the wire. `catalog` of the result = the plain-data part of the workshop catalog that convert.js
 * loadoutToMech needs (config, baseMech, rules, factions, the offered parts and their weapons): the simulation builds a
 * bought loadout's mech from it exactly as the hangar does. weapons = every weapon those parts bring (balance.weapons
 * entries). null = no catalog / no shop section.
 * @returns {{ shop: object, weapons: object } | null}
 */
export function steelfrontShopData(sf, catalog, factions = null) {
  const S = sf?.shop;
  if (!catalog || !plainObject(S)) return null;
  const scale = typeof S.priceScale === 'number' && S.priceScale > 0 ? S.priceScale : 1;
  const step = typeof S.priceRound === 'number' && S.priceRound > 0 ? S.priceRound : 1;
  const basic = new Set(Array.isArray(S.basic) ? S.basic : []);
  // [C126 round 2] price by tier: catalog price x priceScale x tierFactor[tier], at least tierMin[tier] (data shop._tierPrice)
  const tierNum = (map, tier, fallback) => {
    const v = plainObject(map) ? map[String(tier)] : undefined;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  const priceOf = (p, tier) => Math.max(Math.round((p.price * scale * tierNum(S.tierFactor, tier, 1)) / step) * step,
    tierNum(S.tierMin, tier, 0));
  const items = {};
  const kits = {};
  const parts = {};
  const weapons = {};
  const addWeapon = (id) => { if (typeof id === 'string' && catalog.weapons[id]) weapons[id] = catalog.weapons[id]; };
  addWeapon(LOADOUT_IDS.bashWeapon);
  for (let t = 0; t < SF_TEAMS; t++) {
    const f = steelfrontFaction(sf, t, factions);
    if (!f || items[f] || !Object.hasOwn(catalog.factions, f)) continue;
    const list = [];
    for (const section of SHOP_SECTIONS) {
      for (const p of partsFor(catalog, f, section)) {
        const free = basic.has(p.id);
        const tier = free ? 0 : tierFor(p, f);
        // [C145] a paid shield arm costs shop.shieldPrice[tier] (start = shield + one T1 weapon; steelfrontShop.js shopItemPrice)
        list.push({ id: p.id, section, tier, price: free ? 0 : shopItemPrice(S, p, tier, priceOf(p, tier), catalog.config) });
        parts[p.id] = p;
        addWeapon(p.weapon?.id);
        addWeapon(p.auxWeapon?.id);
      }
    }
    list.sort((a, b) => SHOP_SECTIONS.indexOf(a.section) - SHOP_SECTIONS.indexOf(b.section) || a.tier - b.tier
      || a.price - b.price || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    items[f] = list;
    // the team's start kit by slot (every item of it must be in the offer: the simulation starts each mech's loadout there)
    const k = steelfrontKitLoadout(sf, t, factions);
    if (k) kits[f] = { legs: k.legs, torso: k.torso, armL: k.armL, armR: k.armR };
  }
  if (Object.keys(items).length === 0) return null;
  // plain JSON copies: the fingerprint / network see data, never the catalog objects themselves
  const copy = (v) => JSON.parse(JSON.stringify(v));
  return {
    shop: { ...copy(S), items, kits, catalog: copy({ config: catalog.config, baseMech: catalog.baseMech, rules: catalog.rules,
      factions: catalog.factions, parts, weapons }) },
    weapons,
  };
}

/**
 * [C123 round 2] The raw start kit loadout of team t ({ faction, legs, torso, armL, armR }, not checked against the catalog;
 * null = no kit): startKit.default with startKit.byFaction[faction] over it, faction = factions[t] ?? factions.default[t].
 * steelfrontKit builds the balance mechs from it; the arena shows its part names (cockpit diagnostics).
 */
export function steelfrontKitLoadout(sf, t, factions = null) {
  if (!plainObject(sf?.startKit)) return null;
  const defaults = Array.isArray(sf.factions?.default) ? sf.factions.default : [];
  const faction = (Array.isArray(factions) ? factions[t] : null) ?? defaults[t];
  const by = sf.startKit.byFaction;
  const over = typeof faction === 'string' && plainObject(by) && Object.hasOwn(by, faction) && plainObject(by[faction]) ? by[faction] : null;
  const base = plainObject(sf.startKit.default) ? sf.startKit.default : null;
  if (!base && !over) return null;
  const kit = { ...(base ?? {}), ...(over ?? {}) };
  return { faction, legs: kit.legs, torso: kit.torso, armL: kit.armL, armR: kit.armR };
}

/** [C123] Start kit ids a Steelfront balance carries (after steelfrontKit; null = the mode's default mech) */
const kitTeamMechs = (balance) => Array.from({ length: SF_TEAMS }, (_, t) => (balance.mechs?.[steelfrontKitId(t)] ? steelfrontKitId(t) : null));

/**
 * [C16] Humans with a pilot bonus but without an accepted loadout play the mode's default mech: a copy of it under netMechId(i)
 * carries their pilotMods (convert.js withPilotCopy), so bots with the same default mech get none. `resolve(balance, mechIds)`
 * resolves the match as planMatch / matchFromStart do; it is called (at most once) only when such a pilot exists, to learn
 * which default mech each slot gets. Host and clients run the same steps in the same order = the same balance (fingerprint).
 * pilots = null (option off) or no progression = lb unchanged.
 * @returns {{ balance: object, mechIds: (string|null)[] }}
 */
function withDefaultPilotMechs(lb, pilots, progression, resolve) {
  if (!pilots || !progression) return lb;
  let balance = lb.balance;
  let mechIds = lb.mechIds;
  let match;
  for (let i = 0; i < mechIds.length; i++) {
    if (mechIds[i] || !pilots[i]) continue;
    const p = acceptPilot(progression, pilots[i]);
    const mods = p ? pilotEntryMods(progression, p) : null;
    if (!mods) continue;
    if (match === undefined) match = resolve(lb.balance, lb.mechIds);   // the default mechs before any copy
    const next = withPilotCopy(balance, netMechId(i), match?.mechs?.[i]?.mech, mods);
    if (next === balance) continue;
    balance = next;
    if (mechIds === lb.mechIds) mechIds = [...lb.mechIds];
    mechIds[i] = netMechId(i);
  }
  return { balance, mechIds, choiceIds: lb.choiceIds };   // [C67] saved loadouts unchanged (they carry their pilot)
}

/** Team of a slot (0 = A, 1 = B) */
export const slotTeam = (slot) => (slot <= NET_LOBBY.teamSlots ? 0 : 1);

/** Index of a slot within its team (0-based) */
export const slotInTeam = (slot) => (slot - 1) % NET_LOBBY.teamSlots;

/** Is the slot active for the team sizes? */
export const slotActive = (slot, sizes) => slotInTeam(slot) < sizes[slotTeam(slot)];

/** [C20] Is the lobby state / start payload a free for all? */
export const isFfa = (st) => st?.format === MATCH_FORMAT.FFA;

/** [C20] Do free active slots become bots? (missing = yes) */
export const fillsBots = (st) => st?.bots !== false;

/** [C26] Is the lobby state / start payload a co-op (Defense)? */
export const isCoop = (st) => st?.format === MATCH_FORMAT.COOP;

/**
 * [C45] Does the lobby show clients the difficulty? Only when it matters to them: bots fill free slots, or co-op
 * (Defense: it sets the monsters). Without bots it only drives the AI that takes over a player who left.
 */
export const showsDifficulty = (st) => fillsBots(st) || isCoop(st);

/** [C26] One slot list without teams (free for all, co-op)? */
export const isSlotList = (st) => isFfa(st) || isCoop(st);

/** [C20] Is the slot active in the lobby state / start payload (teams: sizes per team; free for all / co-op: 1..players) */
export const lobbySlotActive = (st, slot) => (isSlotList(st) ? slot >= 1 && slot <= st.players : slotActive(slot, st.sizes));

/**
 * [C67] Mechs per team of a team format (both teams always equal, PLAN kap. 1 2026-12-11): bots on ("fill up to the
 * maximum") = the larger of the two team sizes; bots off = the larger human count (the smaller team gets bots). Humans
 * per team = seated players (slots with a peer). Free for all / co-op: null (no teams).
 */
export function teamTarget(st) {
  if (isSlotList(st)) return null;
  if (fillsBots(st)) return Math.max(st.sizes[0], st.sizes[1]);
  const humans = [0, 0];
  for (const s of st.slots ?? []) if (s?.peerId) humans[slotTeam(s.slot)]++;
  return Math.max(humans[0], humans[1]);
}

/**
 * [C67] Slots that will be bots in a team format: per team the lowest free slots until the team has teamTarget mechs
 * (humans first). Their spawn index (slotInTeam) stays below the target, so within the arena's team size. Free for all /
 * co-op: the free active slots when bots are on (as before), else none.
 */
export function lobbyBotSlots(st) {
  const out = new Set();
  const free = (slot) => !st.slots?.[slot - 1]?.peerId;
  if (isSlotList(st)) {
    if (fillsBots(st)) for (let slot = 1; slot <= NET_LOBBY.slots; slot++) if (lobbySlotActive(st, slot) && free(slot)) out.add(slot);
    return out;
  }
  const target = teamTarget(st);
  for (let team = 0; team < 2; team++) {
    let have = 0;
    for (let slot = 1; slot <= NET_LOBBY.slots; slot++) if (slotTeam(slot) === team && !free(slot)) have++;
    for (let slot = 1; slot <= NET_LOBBY.slots && have < target; slot++) {
      if (slotTeam(slot) === team && free(slot)) { out.add(slot); have++; }
    }
  }
  return out;
}

/** [C20] Number of active slots (teams: a + b; free for all / co-op: players) */
export const lobbyActiveCount = (st) => (isSlotList(st) ? st.players : st.sizes[0] + st.sizes[1]);

/** [C20] Valid match format id or null ([C26] coop) */
export const cleanFormat = (v) => (v === MATCH_FORMAT.TEAMS || v === MATCH_FORMAT.FFA || v === MATCH_FORMAT.COOP ? v : null);

/** [C26] Fewest players of a slot-list format (free for all 2, co-op 1) */
const minSlotPlayers = (format) => (format === MATCH_FORMAT.COOP ? COOP_MIN_MECHS : FFA_MIN_MECHS);

/** Why a lobby setup cannot start (i18n keys) */
export const SETUP_ERROR = Object.freeze({
  teamSize: 'net.error.teamSizeTooBig',     // more than the mode / arena allow
  mode: 'net.error.mode',
  noPlayers: 'net.error.noPlayers',
  players: 'net.error.players',             // [C20] free for all: player count outside the mode's / arena's range
  needPlayers: 'net.error.needPlayers',     // [C20] bots off: fewer humans than the mode's minimum (2)
  teamEmpty: 'net.error.teamEmpty',         // [C20] bots off: a team without a human
  arena: 'net.error.arena',                 // [C29a] the chosen map is not one of the mode's (balance.modes.<id>.arenas)
});

/** [C20] Player range of a slot-list mode: { min, max } (mode minMechs / maxMechs, arena ffaSpawns - [C26] co-op:
 *  coopSpawns -, lobby slots), null = a team mode */
export function ffaPlayerRange(balance, mode, arenaData) {
  const lim = modeLimits(balance, mode);
  if (!lim?.ffa && !lim?.coop) return null;
  const zones = lim.coop ? 0 : zoneCount(arenaData);   // [C27] an arena with spawn zones: zones x maxPerZone
  const list = lim.coop ? arenaData?.coopSpawns : arenaData?.ffaSpawns;
  const spawns = zones > 0 ? zones * ARENA_SPAWN.maxPerZone : (Array.isArray(list) ? list.length : 0);
  return { min: lim.minMechs, max: Math.min(lim.maxMechs, spawns, NET_LOBBY.slots) };
}

/** Largest team size the mode and arena allow (mode maxTeamSize, teamSpawns of both teams - [C27] spawn zones:
 *  ARENA_SPAWN.maxPerZone -, lobby slots) */
export function maxTeamSize(balance, mode, arenaData) {
  const m = balance.modes?.[mode];
  if (!m) return 0;
  const spawns = arenaData?.teamSpawns;
  if (modeLimits(balance, mode)?.tdm) {   // [C67] team deathmatch: bunkers of team A and B (world.js checks their bays)
    const b = Array.isArray(arenaData?.bunkers) ? arenaData.bunkers : [];
    const has = (t) => b.some((x) => x?.team === t);
    return has(0) && has(1) ? Math.min(m.maxTeamSize ?? 0, NET_LOBBY.teamSlots) : 0;
  }
  const perTeam = zoneCount(arenaData) > 0 ? ARENA_SPAWN.maxPerZone
    : Array.isArray(spawns) && spawns.length >= 2 ? Math.min(spawns[0]?.length ?? 0, spawns[1]?.length ?? 0) : 0;
  return Math.min(m.maxTeamSize ?? 0, perTeam, NET_LOBBY.teamSlots);
}

/**
 * [C29a] Most bots of a single-player round (player + bots against it) the mode and the arena allow: the mode's
 * maxEnemies, the arena's enemySpawns ([C27] spawn zones: zones x ARENA_SPAWN.maxPerZone minus the player).
 */
export function soloMaxEnemies(balance, mode, arenaData) {
  const m = balance?.modes?.[mode];
  if (!m) return 0;
  const zones = zoneCount(arenaData);
  const spawns = zones > 0 ? zones * ARENA_SPAWN.maxPerZone - 1
    : (Array.isArray(arenaData?.enemySpawns) ? arenaData.enemySpawns.length : 0);
  return Math.max(0, Math.min(m.maxEnemies ?? 0, spawns));
}

/**
 * [C29a] Limits of a map choice: the arena data of every map the choice may end on (one map, or all of the mode for
 * RANDOM_ARENA) -> the smallest of each limit, so a setup valid here is valid on whichever map is picked.
 * { range: ffaPlayerRange | null, maxTeamSize, soloMaxEnemies }; null = no arena data.
 */
export function arenaChoiceLimits(balance, mode, arenaDataList) {
  const list = Array.isArray(arenaDataList) ? arenaDataList.filter(Boolean) : [];
  if (list.length === 0) return null;
  let range = null;
  let team = Infinity;
  let solo = Infinity;
  for (const a of list) {
    const r = ffaPlayerRange(balance, mode, a);
    if (r) range = range ? { min: r.min, max: Math.min(range.max, r.max) } : r;
    team = Math.min(team, maxTeamSize(balance, mode, a));
    solo = Math.min(solo, soloMaxEnemies(balance, mode, a));
  }
  return { range, maxTeamSize: team, soloMaxEnemies: solo };
}

/**
 * Lobby slots in simulation order: the host's slot first, then the other active slots by slot number.
 * Shared by planMatch (host) and matchOptions (client re-resolving the match from the start payload).
 */
function slotOrder(lobby, hostSlot) {
  const order = [];
  const bots = fillsBots(lobby);
  const teamBots = isSlotList(lobby) ? null : lobbyBotSlots(lobby);   // [C67] team formats: balanced teams
  const use = teamBots ? (slot) => !!lobby.slots[slot - 1]?.peerId || teamBots.has(slot)
    : (slot) => lobbySlotActive(lobby, slot) && (bots || !!lobby.slots[slot - 1]?.peerId);   // [C20] bots off
  if (hostSlot && use(hostSlot)) order.push(hostSlot);
  for (let slot = 1; slot <= NET_LOBBY.slots; slot++) {
    if (slot !== hostSlot && use(slot)) order.push(slot);
  }
  return order;
}

/**
 * resolveMatch options of a network match: the team roster from the slots in simulation order
 * (mechs: [{ team, spawn, ai: true, mech? }]; mechIds[i] = balance mech of mech i (loadoutBalance), missing / null =
 * the mode's default per team) + the AI difficulty. [C20] ffa: mech i = team i, spawn i. [C26] format 'coop': team 0,
 * spawn i (the `ffa` argument may be a format string; true = 'ffa').
 * [C67] tdm = { bots: bool[], choiceIds: string[][] } (team deathmatch, else null): a bot picks its loadout in the
 * simulation (autoChoice), a human gets choices [its mech, ...the balance ids of its accepted saved loadouts].
 * [C74] humans = bool[] (mech i has a player): co-op mechs carry human: true (Defense crystals, src/sim/crystals.js).
 */
export function matchOptions(slots, difficulty, mechIds = null, ffa = false, tdm = null, humans = null) {
  const format = ffa === true ? MATCH_FORMAT.FFA : ffa;
  return {
    difficulty,
    mechs: slots.map((slot, i) => {
      const e = format === MATCH_FORMAT.FFA ? { team: i, spawn: i, ai: true }
        : format === MATCH_FORMAT.COOP ? { team: 0, spawn: i, ai: true, human: humans?.[i] === true }
          : { team: slotTeam(slot), spawn: slotInTeam(slot), ai: true };
      if (typeof mechIds?.[i] === 'string') e.mech = mechIds[i];
      if (tdm) {   // choices[0] stands for the mech itself (match.js cleanChoices)
        if (tdm.bots?.[i]) e.autoChoice = true;
        else e.choices = [null, ...(tdm.choiceIds?.[i] ?? [])];
      }
      return e;
    }),
  };
}

/**
 * Plans the match from the lobby state.
 * @param {object} balance    parsed data/balance.json
 * @param {object} arenaData  parsed data/arenas/<id>.json of the mode's arena
 * @param {object} lobby      { mode, difficulty, sizes: [a, b], format?, players?, bots?, slots: [{ slot, peerId|null, name }] (8) }
 * @param {string} hostId     the host's peer id (its slot is mech 0)
 * @param {object} [loadouts] { catalog, loadoutOf: (peerId) => raw loadout | null } (block C7c; none = default mechs),
 *                            [C29a] arena: the concrete arena id of this round (the host decides RANDOM_ARENA before);
 *                            missing = lobby.arena when concrete, else the mode's default arena. arenaData must be its data.
 *                            [C16] pilotOf: (peerId) => raw pilot | null, progression: cleaned data/progression.json; the
 *                            pilots go into mechs[i].pilot (checked: acceptPilot), their bonuses into the balance only when
 *                            pilotBonusOn(lobby) and progression is there; without progression no pilots at all
 * @returns {{ ok: true, match, balance, pilotBonus: boolean,
 *   mechs: [{ mech, slot, team, peerId|null, name, bot, host, loadout|null, pilot|null }] }
 *   | { ok: false, error }}  balance = the base balance + the accepted loadouts (the match runs on it)
 */
export function planMatch(balance, arenaData, lobby, hostId, { catalog = null, loadoutOf = null, arena = null, pilotOf = null,
  progression = null, loadoutsOf = null } = {}) {   // [C67] loadoutsOf: (peerId) => raw saved loadouts (team deathmatch)
  if (!NET_LOBBY.netModes.includes(lobby.mode) || !balance.modes?.[lobby.mode]) return { ok: false, error: SETUP_ERROR.mode };
  const ffa = isFfa(lobby);
  const coop = isCoop(lobby);   // [C26]
  const list = ffa || coop;
  const lim = modeLimits(balance, lobby.mode);
  if (!lim || lim.ffa !== ffa || lim.coop !== coop) return { ok: false, error: SETUP_ERROR.mode };   // [C20] format must be the mode's
  if (list) {
    const range = ffaPlayerRange(balance, lobby.mode, arenaData);
    if (!Number.isInteger(lobby.players) || lobby.players < range.min || lobby.players > range.max) {
      return { ok: false, error: SETUP_ERROR.players };
    }
  } else {
    const [a, b] = lobby.sizes;
    const max = maxTeamSize(balance, lobby.mode, arenaData);
    if (a < 1 || b < 1 || a > max || b > max) return { ok: false, error: SETUP_ERROR.teamSize };
  }
  const hostSlot = lobby.slots.find((s) => s.peerId && s.peerId === hostId)?.slot ?? 0;
  const order = slotOrder(lobby, hostSlot);
  const peerOf = (slot) => lobby.slots[slot - 1]?.peerId ?? null;
  if (!order.some(peerOf)) return { ok: false, error: SETUP_ERROR.noPlayers };
  // [C20] only the humans play; [C67] teams are balanced with bots, so a team without a human is fine
  if (!fillsBots(lobby) && list && order.length < Math.max(minSlotPlayers(lobby.format), lim.minMechs)) {
    return { ok: false, error: SETUP_ERROR.needPlayers };
  }
  if (!list && teamTarget(lobby) > maxTeamSize(balance, lobby.mode, arenaData)) return { ok: false, error: SETUP_ERROR.teamSize };
  // [C123] Steelfront: everybody starts on the team's start kit - no own loadouts, saved loadouts or pilot bonuses
  const sf = lim.steelfront === true;
  const kit = sf ? steelfrontKit(balance, catalog) : null;
  const raw = order.map((slot) => (!sf && peerOf(slot) && loadoutOf ? acceptLoadout(catalog, loadoutOf(peerOf(slot))) : null));
  // [C16] pilots of the humans (bots none); their bonuses only with the lobby option on. Without progression data the host
  // cannot check them: no pilots at all and pilotBonus false in the payload (else a client with data would build bonuses the
  // host did not = a fingerprint mismatch, and unchecked skills could blow up the payload)
  const pilots = order.map((slot) => (peerOf(slot) && pilotOf && progression ? acceptPilot(progression, pilotOf(peerOf(slot))) : null));
  const pilotBonus = pilotBonusOn(lobby) && !!progression && !sf;
  const bonusPilots = pilotBonus ? pilots : null;
  // [C67] team deathmatch: every human's saved loadouts (checked like the active one; bots none, they pick in the sim)
  const tdm = lim.tdm;
  const rawChoices = order.map((slot) => (tdm && !sf && peerOf(slot) && loadoutsOf && catalog
    ? cleanNetLoadouts(loadoutsOf(peerOf(slot))).map((l) => acceptLoadout(catalog, l)).filter(Boolean) : []));
  const lbLoadouts = loadoutBalance(kit ? kit.balance : balance, catalog, raw, bonusPilots, progression, rawChoices);
  const tdmOf = (ids) => (tdm ? { bots: order.map((slot) => !peerOf(slot)), choiceIds: ids } : null);
  // [C29a] the round's map: must be one of the mode's (resolveMatch falls back to the default for any other)
  const arenaId = typeof arena === 'string' && arena !== RANDOM_ARENA ? arena
    : (typeof lobby.arena === 'string' && lobby.arena !== RANDOM_ARENA ? lobby.arena : null);
  const resolveWith = (b, ids, choiceIds = lbLoadouts.choiceIds) => {
    const options = matchOptions(order, lobby.difficulty, ids, lobby.format, tdmOf(choiceIds),
      order.map((slot) => !!peerOf(slot)));   // [C74] players' mechs (crystals)
    if (arenaId) options.arena = arenaId;
    Object.assign(options, defenseOptionsOf(lobby));   // [C74 / C78] Defense building, death wipe, respawn between waves
    if (kit) options.teamMechs = kit.teamMechs;        // [C123] Steelfront start kit per team
    return resolveMatch(b, lobby.mode, options);
  };
  const lb = withDefaultPilotMechs(lbLoadouts, bonusPilots, progression, resolveWith);   // [C16] default mech + pilot bonus
  const match = resolveWith(lb.balance, lb.mechIds, lb.choiceIds);
  if (arenaId && match.arena !== arenaId) return { ok: false, error: SETUP_ERROR.arena };
  if (!matchFits(match, lobby.format, order.length)) {
    return { ok: false, error: list ? SETUP_ERROR.players : SETUP_ERROR.teamSize };
  }
  const mechs = order.map((slot, mech) => {
    const s = lobby.slots[slot - 1];
    const peerId = s?.peerId ?? null;
    // [C67] loadouts = the accepted saved loadouts in choice order (choices 1..; only those that built a mech)
    // (review S4: exactly the ones that built a choice, in choice order - choiceSrc - not the first N)
    const loadouts = rawChoices[mech].length > 0 ? (lbLoadouts.choiceSrc?.[mech] ?? []).map((k) => rawChoices[mech][k]) : null;
    return { mech, slot, team: mechTeam(lobby.format, slot, mech), peerId, name: peerId ? s.name : '', bot: !peerId,
      host: peerId === hostId, loadout: lbLoadouts.mechIds[mech] ? raw[mech] : null,
      // [C87] + the player's portrait id (shown in the round results; not part of acceptPilot / the balance)
      pilot: withPortrait(pilots[mech], peerId && pilotOf ? pilotOf(peerId) : null),
      ...(loadouts && loadouts.length > 0 ? { loadouts } : {}) };
  });
  return { ok: true, match, balance: lb.balance, mechs, pilotBonus };
}

/** [C26] Team of mech `mech` in lobby slot `slot` (teams: by slot; free for all: own team; co-op: all team 0) */
const mechTeam = (format, slot, mech) => (format === MATCH_FORMAT.FFA ? mech : format === MATCH_FORMAT.COOP ? 0 : slotTeam(slot));

/** [C26] Did resolveMatch build the match the lobby asked for (format, mech count)? */
function matchFits(match, format, count) {
  if (match.mechs.length !== count) return false;
  if (format === MATCH_FORMAT.COOP) return match.coop === true && !match.teamMatch;
  return match.teamMatch && !match.coop && match.ffa === (format === MATCH_FORMAT.FFA);
}

/**
 * Every peer: the balance of a validated start payload = the base balance + the payload's loadouts built with the
 * peer's own catalog (compare dataFingerprint(result, arenaData) with start.dataHash, then matchFromStart on it).
 * [C16] + the pilots' skill multipliers (start.pilotBonus) checked with the peer's own progression data: different data = a
 * different patch = the fingerprint check fails (instead of simulating different mechs). Without progression = no bonuses.
 */
export function startBalance(balance, catalog, start, progression = null) {
  // [C123] Steelfront: the start kit only (planMatch builds no loadouts, saved loadouts or pilot bonuses there)
  if (modeLimits(balance, start.mode)?.steelfront) return steelfrontKit(balance, catalog).balance;
  const pilots = pilotBonusOn(start) ? start.mechs.map((m) => m.pilot ?? null) : null;   // [C16] pilots
  const lb = loadoutBalance(balance, catalog, start.mechs.map((m) => m.loadout), pilots, progression,
    start.mechs.map((m) => m.loadouts ?? null));   // [C67] saved loadouts (team deathmatch)
  // [C16] humans without a loadout: the default mech's copy with their bonus, resolved exactly as planMatch / matchFromStart
  const resolve = (b, ids) => (b.modes?.[start.mode] ? resolveMatch(b, start.mode, {
    ...matchOptions(start.mechs.map((m) => m.slot), start.difficulty, ids, start.format, startTdm(b, start, lb.choiceIds),
      start.mechs.map((m) => m.bot !== true)),   // [C74] players' mechs
    arena: start.arena, ...defenseOptionsOf(start) }) : null);   // [C74 / C78]
  return withDefaultPilotMechs(lb, pilots, progression, resolve).balance;
}

/** [C67] matchOptions' team-deathmatch part of a start payload (null = not a team deathmatch) */
function startTdm(balance, start, choiceIds) {
  return isTdmMode(balance, start.mode) ? { bots: start.mechs.map((m) => m.bot === true), choiceIds } : null;
}

/** [C67] Balance ids of the saved loadouts of every mech of a start payload, as startBalance built them */
const startChoiceIds = (balance, start) => start.mechs.map((m, i) => {
  const ids = [];
  const n = Array.isArray(m.loadouts) ? m.loadouts.length : 0;
  for (let k = 1; k <= n; k++) if (balance.mechs?.[choiceMechId(i, k)]) ids.push(choiceMechId(i, k));
  return ids;
});

/**
 * Client: the match of a validated start payload (readStartPayload), resolved exactly as the host did (same roster
 * order, spawns, difficulty and loadout mechs). `balance` = startBalance(...). Returns the match or null when it
 * does not fit the payload.
 */
export function matchFromStart(balance, start) {
  if (!balance.modes?.[start.mode]) return null;
  // a loadout mech or [C16] the default mech's copy with the pilot's bonus (startBalance builds both as netMechId(i))
  const mechIds = start.mechs.map((m, i) => (balance.mechs?.[netMechId(i)] ? netMechId(i) : null));
  const match = resolveMatch(balance, start.mode, {
    ...matchOptions(start.mechs.map((m) => m.slot), start.difficulty, mechIds, start.format,
      startTdm(balance, start, startChoiceIds(balance, start)), start.mechs.map((m) => m.bot !== true)), arena: start.arena, ...defenseOptionsOf(start),
    teamMechs: kitTeamMechs(balance) });   // [C67]; [C78] Defense options; [C123] Steelfront start kit (other modes ignore it)
  return matchFits(match, start.format, start.mechs.length) && match.arena === start.arena ? match : null;
}

/** FNV-1a fingerprint of the game data the match depends on (hex) */
export function dataFingerprint(balance, arenaData) {
  let h = 0x811c9dc5;
  const s = JSON.stringify(balance) + '|' + JSON.stringify(arenaData);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * The 'start' message of the host. seed: string or uint32; plan from planMatch.
 * { v, app, round, seed, mode, arena, difficulty, sizes, format, players, bots, pilotBonus, defenseBuild (C74),
 *   defenseDeathWipe, defenseRespawnBetweenWaves (C78),
 *   mechs: [{ mech, slot, peerId, name, loadout, pilot }], dataHash, hostId }
 *   (format / players / bots: block C20; players = active slots: teams a + b, free for all 1..players;
 *    [C16] pilotBonus = the host's "no pilot bonuses" option off, pilot = { name, level, skills } | null)
 * dataHash = dataFingerprint(plan.balance, arenaData) (the patched balance)
 */
export function startPayload({ seed, round = 1, lobby, plan, dataHash, hostId }) {
  const ffa = plan.match.ffa === true || plan.match.coop === true;   // [C26] co-op: a slot list like the free for all
  return {
    v: NET_QUANT.version,
    app: NET.p2p.appId,
    round,
    seed: String(seed),
    mode: plan.match.mode,
    arena: plan.match.arena,
    difficulty: plan.match.difficulty,
    sizes: [lobby.sizes[0], lobby.sizes[1]],
    format: plan.match.coop === true ? MATCH_FORMAT.COOP : plan.match.ffa === true ? MATCH_FORMAT.FFA : MATCH_FORMAT.TEAMS,
    players: ffa ? lobby.players : lobby.sizes[0] + lobby.sizes[1],
    bots: fillsBots(lobby),
    // [C16] false = "no pilot bonuses" or a host without progression data (nobody gets pilotMods); planMatch decides it
    pilotBonus: typeof plan.pilotBonus === 'boolean' ? plan.pilotBonus : pilotBonusOn(lobby),
    defenseBuild: plan.match.defenseBuild === true,   // [C74] Defense building on (false: off or not Defense)
    defenseDeathWipe: plan.match.defenseDeathWipe === true,                       // [C78] (false: off or not Defense)
    defenseRespawnBetweenWaves: plan.match.defenseRespawnBetweenWaves === true,   // [C78]
    mechs: plan.mechs.map((m) => ({ mech: m.mech, slot: m.slot, peerId: m.peerId, name: m.name, loadout: m.loadout ?? null,
      pilot: m.pilot ?? null,          // [C16] { name, level, skills } | null (bots)
      ...(Array.isArray(m.loadouts) && m.loadouts.length > 0 ? { loadouts: m.loadouts } : {}) })),   // [C67] saved loadouts
    dataHash,
    hostId,
  };
}

/**
 * Client: validates a received 'start' message. Returns the cleaned payload or null (garbage / other version).
 * The client then loads balance + arena, checks dataFingerprint === payload.dataHash and resolves the match with
 * matchFromStart(balance, payload) (the same roster as the host's planMatch).
 */
export function readStartPayload(p) {
  if (!plainObject(p)) return null;
  if (p.v !== NET_QUANT.version || p.app !== NET.p2p.appId) return null;
  const mode = cleanId(p.mode);
  const arena = cleanId(p.arena);
  const difficulty = p.difficulty === null ? null : cleanId(p.difficulty);
  const hostId = cleanPeerId(p.hostId);
  if (!mode || !arena || (p.difficulty !== null && !difficulty) || !hostId) return null;
  if (typeof p.seed !== 'string' || !p.seed || p.seed.length > NET_LIMITS.maxSeedLength) return null;
  if (typeof p.dataHash !== 'string' || !/^[0-9a-f]{8}$/.test(p.dataHash)) return null;
  if (!Array.isArray(p.sizes) || p.sizes.length !== 2) return null;
  const sizes = [cleanInt(p.sizes[0], 1, NET_LOBBY.maxTeamSize, 0), cleanInt(p.sizes[1], 1, NET_LOBBY.maxTeamSize, 0)];
  if (!sizes[0] || !sizes[1]) return null;
  // [C20] format, players (= active slots), bots
  const format = cleanFormat(p.format);
  if (!format || typeof p.bots !== 'boolean') return null;
  if (typeof p.pilotBonus !== 'boolean') return null;   // [C16] protocol v11
  // [C74] protocol v16, [C78] v18: the Defense options are booleans (missing = on)
  for (const k of DEFENSE_OPTION_KEYS) if (p[k] !== undefined && typeof p[k] !== 'boolean') return null;
  const ffa = format === MATCH_FORMAT.FFA;
  const list = ffa || format === MATCH_FORMAT.COOP;   // [C26] co-op: slot list, all team 0
  const players = list ? cleanInt(p.players, minSlotPlayers(format), NET_LOBBY.slots, 0) : sizes[0] + sizes[1];
  if (!players || p.players !== players) return null;
  const shape = { format, players, sizes };
  // bots off: at least 2 / one per team (matchFromStart checks teams) / [C26] co-op 1
  const minMechs = list ? minSlotPlayers(format) : MATCH_TEAMS;
  // [C67] teams: both teams equally big (bots balance them), bots on = max(sizes) per team, slots below that size
  const teamCap = Math.max(sizes[0], sizes[1]);
  if (!Array.isArray(p.mechs)) return null;
  if (list ? p.mechs.length > players || (p.bots ? p.mechs.length !== players : p.mechs.length < minMechs)
    : p.mechs.length % 2 !== 0 || p.mechs.length < minMechs || p.mechs.length > 2 * teamCap
      || (p.bots && p.mechs.length !== 2 * teamCap)) {
    return null;
  }
  const perTeam = [0, 0];
  const mechs = [];
  const seen = new Set();
  for (let i = 0; i < p.mechs.length; i++) {
    const m = p.mechs[i];
    if (!plainObject(m) || m.mech !== i) return null;
    const slot = cleanInt(m.slot, 1, NET_LOBBY.slots, 0);
    if (!slot || seen.has(slot)) return null;
    if (list ? !lobbySlotActive(shape, slot) : slotInTeam(slot) >= teamCap) return null;   // [C67] teams: any slot below the cap
    seen.add(slot);
    if (!list) perTeam[slotTeam(slot)]++;
    const peerId = m.peerId === null ? null : cleanPeerId(m.peerId);
    if (m.peerId !== null && !peerId) return null;
    if (list && !p.bots && !peerId) return null;   // bots off: every mech starts as a human ([C67] teams: bots balance them)
    const loadout = m.loadout == null ? null : cleanNetLoadout(m.loadout);
    if ((m.loadout != null && !loadout) || (loadout && !peerId)) return null;   // garbage / a bot with a loadout
    // [C16] pilot shape (cleanNetPilot: bad points dropped, never the payload); a bot has none
    const pilot = peerId && m.pilot != null ? cleanNetPilot(m.pilot) : null;
    // [C67] saved loadouts (team deathmatch): an array of clean loadouts of a human, every entry valid, at most maxChoices
    let loadouts = null;
    if (m.loadouts != null) {
      if (!peerId || !Array.isArray(m.loadouts) || m.loadouts.length > NET_LOADOUT.maxChoices) return null;
      loadouts = cleanNetLoadouts(m.loadouts);
      if (loadouts.length !== m.loadouts.length) return null;
    }
    mechs.push({ mech: i, slot, team: mechTeam(format, slot, i), peerId, name: cleanName(m.name), bot: !peerId, loadout, pilot,
      loadouts });
  }
  if (!list && perTeam[0] !== perTeam[1]) return null;   // [C67] teams always even
  return {
    v: p.v, round: cleanInt(p.round, 0, NET_LOBBY.maxRound, 1), seed: p.seed, mode, arena, difficulty, sizes,
    format, players, bots: p.bots, pilotBonus: p.pilotBonus, ...defenseOptionsOf(p), mechs, dataHash: p.dataHash, hostId,
  };
}
