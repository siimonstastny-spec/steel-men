// STEEL MEN: Crew - Steelfront assembly (block C126): buying and swapping parts during the match, the match inventory, the
// repair in an assembly zone, and the bots' simple purchases. ArenaSim calls it when the Steelfront balance carries a shop
// (balance.steelfront.shop: built by src/net/matchSetup.js steelfrontKit from the workshop catalog - plain data, part of the
// data fingerprint, the same on host and clients); without it (no catalog, tests without the kit) sim.shop stays null.
//
//   createShop(sim, balance)        once (ArenaSim constructor, after createSteelfront / createReinforce): state below
//   resetShop(sim)                  round start: every mech back on its team's start kit, nothing owned, zones free
//   stepShop(sim, playerCmd)        every tick before the bodies move (ArenaSim 1f): zones (who is in which), purchase
//                                   commands, mounting (a mech mounting a part stands: mech.servicing, like the service)
//   repairShop(sim, dt)             every tick at the end (steelfront.js stepSteelfront): repair of the mechs in their zones
//   botShopPick(sim, i)             -> (slot + 1) << 8 | item of the part a bot buys next (0 = nothing) - MechBrain
//   zoneOf / zoneOwner / loadoutItem / ownsItem / shopItems / fitLeft   reads (HUD, panel, bots, tests)
//   mirrorShop(sim, d), hashShop(sim, add)   network mirror (NetMirror), state hash
//
// [C145] createShop also sets up the growth / arm shield rules (steelfrontGrowth.js createGrowth: the only Steelfront
// constructor hook that sees the balance); a paid shield arm costs shop.shieldPrice[tier] (shopItemPrice, applied by
// matchSetup.js when it builds the offer - the items arrive with that price).
//
// Command (one per mech per tick, like every player action): cmd.shopSlot = slot + 1 (SHOP_SLOTS index; 0 / missing = no
// purchase), cmd.shopItem = index into the team's offer (shopItems). The simulation checks: the mech lives and stands in its
// own zone, mounts nothing right now, the part is offered for that slot, enough money (or a free owned copy: freeFor,
// shop.freeReturn - round 3: one bought copy per slot, an arm in both arm slots = 2 copies),
// the loadout stays valid (hangar rules: an arm not heavier than torso mass x compat). A refused command = EV.SF_SHOP_DENIED
// with the reason (SHOP_DENY) and no change; the same part as mounted = nothing at all (a held command repeats every tick).
// A purchase pays at once and the part is owned until the match ends (no selling); mounting takes assembly.swapSeconds, the
// mech stands meanwhile, then the new part is on (EV.SF_FITTED): the mech is rebuilt from its new loadout exactly as the
// hangar builds a loadout (convert.js loadoutToMech -> world.js prepareMech, + slot weapons / active abilities); the other
// parts keep their HP, the new part comes full. A respawn builds the mech from its current loadout (reinforce.js keeps the
// definition as its only loadout choice). Death during the mounting: the part stays owned, not mounted.
//
// Zones (arena steelfront.assemblies { team, x, z, r }): a zone belongs to the first living mech of its team inside it (flat
// distance <= r), as long as it stays inside; one zone per mech, one mech per zone (assembly.maxPerZone 1 - the only value
// supported). An enemy inside does nothing. Repair: every part of the zone's owner (also a broken arm) + arm shields by
// assembly.repairPerSecond x max HP per second (service.js repairParts; an arm works again from armUsableAt).
// Deterministic (no rng, no clock), no three.js / DOM. Allocation only on a purchase (a new loadout's mech definition is
// built once and cached per team + loadout) and at construction - nothing per tick.
//
// sim.shop = {
//   rules: { swapTicks, repairPerSecond, armUsableAt, freeReturn, botOrder: [slot index], rangedFirst },
//   catalog,                         // balance.steelfront.shop.catalog (plain data for loadoutToMech)
//   teams: [{ faction, items: [{ id, section, tier, price, ranged, mass }], kit: [item x 4] }]
//   zones: [{ team, x, z, r, r2 }], owner: Int8Array(zones) (mech, -1 free), zoneOf: Int8Array(mechs) (zone, -1 none),
//   loadout: Uint8Array(mechs x 4) (item per slot), owned: Uint8Array(mechs x maxItems) (copies bought this match, 0..SHOP_OWNED_MAX; round 3),
//   fitSlot / fitItem / fitTicks (mounting in progress, ticks left; 0 = none),
//   kitDef[i] (the start definition of mech i), defs: Map (team:loadout key -> definition),
//   changedTick (last tick a loadout / the inventory changed: the network sends the block around it)
// }

import { EV } from './events.js';
import { createMech, lowerShields } from './mech.js';
import { prepareMech, WEAPON_KIND } from './world.js';
import { prepareAuxWorld, resetAux } from './auxWeapons.js';
import { actDefOf, resetActive } from './activeAbilities.js';
import { resetAbilities } from './abilities.js';
import { sumHp, updateMobility } from './damage.js';
import { repairParts } from './service.js';
import { createGrowth } from './steelfrontGrowth.js';   // [C145]
import { loadoutToMech } from '../loadout/convert.js';                     // the hangar's mech build (pure)
import { validateLoadout, LOADOUT_ERROR } from '../loadout/loadout.js';    // the hangar's loadout rules (pure)

/** Slots of a loadout (cmd.shopSlot - 1, loadout / item order); the same order as the hangar's LOADOUT_SLOTS */
export const SHOP_SLOTS = Object.freeze(['legs', 'torso', 'armL', 'armR']);
/** Catalog sections in offer order (matchSetup sorts the items by it) */
export const SHOP_SECTIONS = Object.freeze(['legs', 'torso', 'arm']);
/** Section of each slot */
export const SHOP_SLOT_SECTION = Object.freeze(['legs', 'torso', 'arm', 'arm']);
/** Why a purchase was refused (EV.SF_SHOP_DENIED.b; the panel's i18n key sf.shop.deny.<lower-case name>) */
export const SHOP_DENY = Object.freeze({ NOT_IN_ZONE: 1, NOT_OFFERED: 2, MONEY: 3, WRONG_SLOT: 4, BUSY: 5, DEAD: 6,
  ARM_TOO_HEAVY: 7, INVALID: 8 });
/** Slots per loadout */
export const SHOP_SLOT_COUNT = SHOP_SLOTS.length;
/** [round 3] Most copies of one part a mech owns: two arm slots share the arm section (the wire carries 2 masks) */
export const SHOP_OWNED_MAX = 2;

const NONE = -1;
const EPS = 1e-6;
const SLOT_OF_PART = Object.freeze({ leftLeg: 0, rightLeg: 0, torso: 1, leftArm: 2, rightArm: 3 });   // convert.js part ids
const SLOT_LEGS = 0, SLOT_TORSO = 1;
const ITEM_SHIFT = 8;   // botShopPick: (slot + 1) << ITEM_SHIFT | item
const ITEM_MASK = (1 << ITEM_SHIFT) - 1;

const ticksOf = (sim, s) => Math.max(0, Math.round(s * sim.hz));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** [C130] Sustained DPS of a prepared weapon: its burst (dps, else damage / fireInterval) over a magazine + reload */
export function sustainedDps(w) {
  if (!w) return 0;
  const burst = w.dps > 0 ? w.dps : (w.fireInterval > 0 ? w.damage / w.fireInterval : 0);
  if (!(w.magazine > 0) || !(w.reloadTime > 0) || !(w.fireInterval > 0) || w.dps > 0) return burst;
  return (w.magazine * w.damage) / (w.magazine * w.fireInterval + w.reloadTime);
}

/**
 * [C145] Is a catalog part a shield arm (an arm without a Crew weapon: it carries the C8 arm shield and is raised, C108 -
 * the same test as loadout.js shieldOf)? `config` = the catalog config (armShield.enabled false = no shield arms).
 */
export function isShieldPart(part, config) {
  return !!part && part.section === 'arm' && !part.weapon && !((part.unusedWeapons?.length ?? 0) > 0)
    && config?.armShield?.enabled === true;   // [C145 round 3] missing = off, as loadout.js shieldOf
}

/**
 * [C145] Price of an offered part in the assembly: a paid shield arm costs shop.shieldPrice[tier] when the data has that
 * tier (data/steelfront.json shop._shieldPrice: a shield + one T1 weapon fit the start money, two T1 weapons do not);
 * every other part keeps `price` (catalog x priceScale x tierFactor, tierMin floor). Pure; round 2: called where the offer
 * is built (matchSetup.js steelfrontShopData), so the offer data, the panel, the purchase and the fingerprint agree.
 * shop = data/steelfront.json shop, config = the catalog config (armShield).
 */
export function shopItemPrice(shop, part, tier, price, config) {
  const v = shop?.shieldPrice ? shop.shieldPrice[String(tier)] : undefined;
  if (!(price > 0) || typeof v !== 'number' || !Number.isFinite(v) || v < 0) return price;
  return isShieldPart(part, config) ? Math.round(v) : price;
}

// scratch (module constants, reused - purchases only)
const scratch4 = new Uint8Array(SHOP_SLOT_COUNT);

// ---------------------------------------------------------------------------------------------------------------- setup

/** Sets up sim.shop (ArenaSim constructor; Steelfront with balance.steelfront.shop and assembly zones), else leaves it null */
export function createShop(sim, balance, arena) {
  sim.shop = null;
  // [C130] the bots' rules (data/steelfront.json `bots`: roles, lanes, jungle, bosses, purchases) - plain data the brains read
  // (src/ai/MobaBrain.js prepares it); set here because ArenaSim keeps no balance and createShop runs before the brains.
  // Also without a shop (null = the brains' defaults). The simulation itself never reads it.
  sim.steelfrontBots = balance?.steelfront?.bots ?? null;
  // [C145] growth of the parts and the Steelfront arm shields (steelfrontGrowth.js) - this is the Steelfront constructor
  // hook that sees the balance; also without an assembly
  createGrowth(sim, balance);
  const sf = balance?.steelfront;
  const data = sf?.shop;
  const W = sim.world.steelfront;
  const zonesData = W ? (arena?.steelfront?.assemblies ?? null) : null;
  if (!data || !data.items || !data.catalog || !Array.isArray(zonesData) || zonesData.length === 0) return;
  const A = sf.assembly ?? {};
  const n = sim.mechs.length;
  const teams = [];
  for (let t = 0; t < W.factions.length; t++) {
    const faction = W.factions[t];
    const raw = faction ? data.items[faction] : null;
    if (!Array.isArray(raw)) return;   // a team without an offer: no shop at all (both teams buy or none)
    const items = raw.map((it) => {
      const part = data.catalog.parts?.[it.id];
      const wid = part?.weapon?.id;
      const w = wid ? sim.world.weapons[wid] : null;
      // [C130] reach = range x sustained DPS of its weapon (lane bots prefer it), hpScore = base HP x (1 + armour term)
      // (junglers prefer it) - tie-breaks of the bots' purchases within a tier only (botShopPlan)
      return { id: it.id, section: it.section, tier: num(it.tier, 0), price: Math.max(0, Math.round(num(it.price, 0))),
        ranged: !!w && w.kind !== WEAPON_KIND.melee, mass: num(part?.mass, 0),
        reach: w && w.kind !== WEAPON_KIND.melee ? num(w.range, 0) * sustainedDps(w) : 0,
        hpScore: num(part?.baseHp, 0) * (1 + num(part?.armorTerm, 0)) };
    });
    const kitIds = data.kits?.[faction];
    const kit = SHOP_SLOTS.map((slot, k) => items.findIndex((it) => it.id === kitIds?.[slot] && it.section === SHOP_SLOT_SECTION[k]));
    if (kit.some((k) => k < 0)) return;   // the start kit must be part of the offer (basic parts)
    teams.push({ faction, items, kit });
  }
  const maxItems = teams.reduce((m, T) => Math.max(m, T.items.length), 0);
  const zones = zonesData.map((z) => ({ team: z.team | 0, x: num(z.x, 0), z: num(z.z, 0), r: Math.max(0, num(z.r, 0)),
    r2: Math.max(0, num(z.r, 0)) ** 2 }));
  const slotIndex = Object.fromEntries(SHOP_SLOTS.map((s, k) => [s, k]));
  const order = (Array.isArray(data.botOrder) ? data.botOrder : SHOP_SLOTS).map((s) => slotIndex[s]).filter((k) => k >= 0);
  const r = sim.reinforce;
  sim.shop = {
    rules: {
      swapTicks: ticksOf(sim, Math.max(0, num(A.swapSeconds, 0))),
      repairPerSecond: Math.max(0, num(A.repairPerSecond, 0)),
      armUsableAt: Math.min(1, Math.max(0, num(A.armUsableAt, 1))),
      freeReturn: data.freeReturn !== false,
      botOrder: order,
      rangedFirst: data.rangedFirst === true,
    },
    catalog: data.catalog,
    auxData: balance.auxWeapons ?? null,
    weaponData: balance.weapons ?? {},
    teams,
    maxItems,
    zones,
    owner: new Int8Array(zones.length).fill(NONE),
    zoneOf: new Int8Array(n).fill(NONE),
    loadout: new Uint8Array(n * SHOP_SLOT_COUNT),
    owned: new Uint8Array(n * Math.max(1, maxItems)),
    fitSlot: new Int8Array(n).fill(NONE),
    fitItem: new Uint8Array(n),
    fitTicks: new Int32Array(n),
    lastDeny: new Int32Array(n),   // [C126 round 3] last refusal of the held command (denyKey), 0 = none: not repeated per tick
    kitDef: sim.mechs.map((m) => m.def),
    defs: new Map(),
    changedTick: 0,
    // parts of the mech shape per slot (from the start definition; every definition has the same shape)
    partSlot: Int8Array.from(sim.mechs[0]?.def.parts ?? [], (p) => SLOT_OF_PART[p.id] ?? NONE),
    mountSlot: Int8Array.from(sim.mechs[0]?.def.mounts ?? [], (mt) => SLOT_OF_PART[sim.mechs[0].def.parts[mt.part].id] ?? NONE),
    reinforce: r,
  };
  // the start kits are their teams' first cached definitions
  for (let i = 0; i < n; i++) {
    const T = teams[sim.mechs[i].team];
    if (T) sim.shop.defs.set(loadoutKey(sim.mechs[i].team, T.kit), sim.mechs[i].def);
  }
}

/** Round start (after resetReinforce): every mech on its start kit, nothing owned, no mounting, zones free */
export function resetShop(sim) {
  const S = sim.shop;
  S.owner.fill(NONE);
  S.zoneOf.fill(NONE);
  S.owned.fill(0);
  S.fitSlot.fill(NONE);
  S.fitTicks.fill(0);
  S.lastDeny.fill(0);
  S.changedTick = sim.tick;
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    const T = S.teams[m.team];
    for (let k = 0; k < SHOP_SLOT_COUNT; k++) S.loadout[i * SHOP_SLOT_COUNT + k] = T ? T.kit[k] : 0;
    // a later round after purchases (the mode has one round; kept total): the start body again, whole (resetReinforce
    // already put choice 0 = the last bought definition on it); position / waiting below stay as reinforce.js set them
    if (m.def !== S.kitDef[i]) swapBody(sim, i, S.kitDef[i], NONE);
    m.servicing = false;
    sim.commands[i].shopSlot = 0;   // no purchase carried over the round start
  }
}

/** Definition + arms of mech i (also the spawn's and reinforce.js's only loadout choice, so a respawn keeps them) */
function setBody(sim, i, def, arms) {
  const m = sim.mechs[i];
  m.def = def;
  m.spawn.def = def;
  m.arms = arms;
  const r = sim.shop.reinforce;
  if (r && r.defs[i]) { r.defs[i][0] = def; r.arms[i][0] = arms; }
}

// ---------------------------------------------------------------------------------------------------------------- reads

/** Zone mech i owns now (-1 none) */
export const zoneOf = (sim, i) => (sim.shop && i >= 0 && i < sim.shop.zoneOf.length ? sim.shop.zoneOf[i] : NONE);
/** Owner of zone z (-1 free) */
export const zoneOwner = (sim, z) => (sim.shop && z >= 0 && z < sim.shop.owner.length ? sim.shop.owner[z] : NONE);
/** Offer of team t (items) or null */
export const shopItems = (sim, t) => sim.shop?.teams[t]?.items ?? null;
/** Item mounted in slot k of mech i */
export const loadoutItem = (sim, i, k) => sim.shop.loadout[i * SHOP_SLOT_COUNT + k];
/** Does mech i own item k (bought this match, or a free basic part / its start kit) */
export function ownsItem(sim, i, k) {
  const S = sim.shop;
  const T = S.teams[sim.mechs[i].team];
  const it = T?.items[k];
  return !!it && (it.price === 0 || S.owned[i * S.maxItems + k] > 0 || T.kit.includes(k));
}
/** Copies of item k mech i bought this match (0..SHOP_OWNED_MAX) */
export const ownedCopies = (sim, i, k) => sim.shop.owned[i * sim.shop.maxItems + k];
/**
 * [round 3] Would mounting item k into slot `slot` of mech i be free: a free part (basic / price 0), or shop.freeReturn and a
 * bought copy not in use by another slot (mounted there, or being mounted there). No allocation.
 */
export function freeFor(sim, i, k, slot) {
  const S = sim.shop;
  const T = S.teams[sim.mechs[i].team];
  const it = T?.items[k];
  if (!it) return false;
  if (it.price === 0) return true;
  if (!S.rules.freeReturn) return false;
  let used = 0;
  const base = i * SHOP_SLOT_COUNT;
  for (let s = 0; s < SHOP_SLOT_COUNT; s++) if (s !== slot && S.loadout[base + s] === k) used++;
  if (S.fitTicks[i] > 0 && S.fitSlot[i] !== slot && S.fitItem[i] === k) used++;
  return S.owned[i * S.maxItems + k] > used;
}
/** Mech i's loadout packed into one integer (item per slot, 8 bits each) - bots notice a change without allocation */
export function loadoutStamp(sim, i) {
  const L = sim.shop.loadout, b = i * SHOP_SLOT_COUNT;
  return ((L[b] << 24) | (L[b + 1] << 16) | (L[b + 2] << 8) | L[b + 3]) >>> 0;
}
/** s left of mech i's mounting (0 = none) */
export const fitLeft = (sim, i) => (sim.shop ? sim.shop.fitTicks[i] * sim.dt : 0);
/** Slot being mounted on mech i (-1 none) */
export const fitSlotOf = (sim, i) => (sim.shop ? sim.shop.fitSlot[i] : NONE);
/** Is mech i inside zone z (flat distance) */
function inZone(S, m, z) {
  const Z = S.zones[z];
  const dx = m.x - Z.x, dz = m.z - Z.z;
  return dx * dx + dz * dz <= Z.r2;
}
/** Nearest free zone of team t to (x, z), or one mech i owns already (-1 none) - bots */
export function freeZoneFor(sim, i, x, z) {
  const S = sim.shop;
  if (!S) return NONE;
  if (S.zoneOf[i] >= 0) return S.zoneOf[i];
  const t = sim.mechs[i].team;
  let best = NONE, bestD = Infinity;
  for (let k = 0; k < S.zones.length; k++) {
    const Z = S.zones[k];
    if (Z.team !== t || S.owner[k] >= 0) continue;
    const d = (Z.x - x) * (Z.x - x) + (Z.z - z) * (Z.z - z);
    if (d < bestD) { bestD = d; best = k; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------- tick

/** One tick, before the bodies move (ArenaSim 1f): zones, purchase commands, mounting */
export function stepShop(sim, playerCmd) {
  const S = sim.shop;
  const mechs = sim.mechs;
  // 1. zones: an owner that left / died frees its zone, then mechs without a zone take a free one of their team (mech order)
  for (let z = 0; z < S.zones.length; z++) {
    const o = S.owner[z];
    if (o < 0) continue;
    const m = mechs[o];
    if (m.alive && !(m.arriving > 0) && inZone(S, m, z)) continue;
    S.owner[z] = NONE;
    S.zoneOf[o] = NONE;
    sim.events.push(EV.SF_ZONE, z, NONE, S.zones[z].team, S.zones[z].x, 0, S.zones[z].z);
  }
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (S.zoneOf[i] >= 0 || !m.alive || m.arriving > 0) continue;
    for (let z = 0; z < S.zones.length; z++) {
      if (S.owner[z] >= 0 || S.zones[z].team !== m.team || !inZone(S, m, z)) continue;
      S.owner[z] = i;
      S.zoneOf[i] = z;
      sim.events.push(EV.SF_ZONE, z, i, m.team, S.zones[z].x, 0, S.zones[z].z);
      break;
    }
  }
  // 2. mounting in progress (a death ends it: the part stays owned), then 3. this tick's purchases
  for (let i = 0; i < mechs.length; i++) {
    if (S.fitTicks[i] <= 0) continue;
    const m = mechs[i];
    if (!m.alive) { endFit(sim, i); continue; }
    m.servicing = true;   // stands (mech.js) and fires nothing until the part is on
    if (--S.fitTicks[i] <= 0) finishFit(sim, i);
  }
  if (sim.winnerTeam >= 0) return;
  for (let i = 0; i < mechs.length; i++) {
    const cmd = sim.commandFor(i, playerCmd);
    const slot = (cmd.shopSlot | 0) - 1;
    if (slot >= 0 && slot < SHOP_SLOT_COUNT) buy(sim, i, slot, cmd.shopItem | 0);
    else S.lastDeny[i] = 0;   // no command: the next refusal is new
  }
}

/** Refusal event (no other state change); the same refusal of the same held command is sent once, not every tick */
function deny(sim, i, reason, slot, item) {
  const S = sim.shop;
  const key = (((slot + 1) & 0xff) << 16) | ((item & 0xff) << 8) | (reason & 0xff);
  if (S.lastDeny[i] === key) return;
  S.lastDeny[i] = key;
  const m = sim.mechs[i];
  const e = sim.events.push(EV.SF_SHOP_DENIED, i, reason, slot, m.x, 0, m.z);
  if (e) e.d = item;
}

/** A purchase / swap command of mech i: slot (SHOP_SLOTS index), item (team offer index) */
function buy(sim, i, slot, item) {
  const S = sim.shop;
  const m = sim.mechs[i];
  const T = S.teams[m.team];
  if (!T) return;
  const base = i * SHOP_SLOT_COUNT;
  if (S.fitTicks[i] > 0) {   // a held command for the part being mounted: quiet
    if (!(S.fitSlot[i] === slot && S.fitItem[i] === item)) deny(sim, i, SHOP_DENY.BUSY, slot, item);
    return;
  }
  if (S.loadout[base + slot] === item) return;   // already mounted: nothing (a held command repeats)
  if (!m.alive || m.arriving > 0) { deny(sim, i, SHOP_DENY.DEAD, slot, item); return; }
  if (S.zoneOf[i] < 0) { deny(sim, i, SHOP_DENY.NOT_IN_ZONE, slot, item); return; }
  const it = item >= 0 && item < T.items.length ? T.items[item] : null;
  if (!it) { deny(sim, i, SHOP_DENY.NOT_OFFERED, slot, item); return; }
  if (it.section !== SHOP_SLOT_SECTION[slot]) { deny(sim, i, SHOP_DENY.WRONG_SLOT, slot, item); return; }
  const cost = freeFor(sim, i, item, slot) ? 0 : it.price;
  const money = sim.steelfront.money;
  if (money[i] < cost) { deny(sim, i, SHOP_DENY.MONEY, slot, item); return; }
  for (let k = 0; k < SHOP_SLOT_COUNT; k++) scratch4[k] = S.loadout[base + k];
  scratch4[slot] = item;
  if (!S.defs.has(loadoutKey(m.team, scratch4))) {   // a loadout built before is valid; a new one: the hangar's rules
    const check = loadoutCheck(S, T, scratch4);
    if (check !== 0) { deny(sim, i, check, slot, item); return; }
    if (!defFor(sim, m.team, scratch4)) { deny(sim, i, SHOP_DENY.INVALID, slot, item); return; }
  }
  money[i] -= cost;
  S.lastDeny[i] = 0;
  // [round 3] copies: an arm part bought once covers one arm slot; the second arm slot needs a second copy
  if (cost > 0) S.owned[i * S.maxItems + item] = Math.min(SHOP_OWNED_MAX, S.owned[i * S.maxItems + item] + 1);
  S.changedTick = sim.tick;
  const e = sim.events.push(EV.SF_SHOP, i, slot, cost, m.x, 0, m.z);
  if (e) e.d = item;
  S.fitSlot[i] = slot;
  S.fitItem[i] = item;
  if (S.rules.swapTicks <= 0) { finishFit(sim, i); return; }
  S.fitTicks[i] = S.rules.swapTicks;
  m.servicing = true;   // stands from this tick on (no sliding out of the zone)
  m.speed = 0; m.strafeSpeed = 0; m.sprinting = false;
}

/** The hangar's rules on a loadout of team items (0 = valid, else SHOP_DENY) - purchases only (allocates) */
function loadoutCheck(S, T, idx) {
  const v = validateLoadout(S.catalog, loadoutOf(T, idx));
  if (v.ok) return 0;
  return v.errors.some((e) => e.code === LOADOUT_ERROR.ARM_TOO_HEAVY) ? SHOP_DENY.ARM_TOO_HEAVY : SHOP_DENY.INVALID;
}

const loadoutOf = (T, idx) => ({ faction: T.faction, legs: T.items[idx[0]].id, torso: T.items[idx[1]].id,
  armL: T.items[idx[2]].id, armR: T.items[idx[3]].id });
const loadoutKey = (team, idx) => `${team}:${idx[0]}:${idx[1]}:${idx[2]}:${idx[3]}`;

/**
 * Simulation definition of team `team`'s loadout idx (item per slot), cached: built like the hangar builds a loadout
 * (loadoutToMech on the shop's catalog data -> prepareMech with the world's weapons - already capped to the mode's ranges -,
 * slot weapons through prepareAuxWorld, active abilities through actDefOf). null = it cannot be built. Allocates (once).
 */
function defFor(sim, team, idx) {
  const S = sim.shop;
  const key = loadoutKey(team, idx);
  const hit = S.defs.get(key);
  if (hit) return hit;
  const T = S.teams[team];
  const built = loadoutToMech(S.catalog, loadoutOf(T, idx));
  if (!built) return null;
  const weapons = sim.world.weapons;
  for (const w of built.mech.weapons) if (w && !weapons[w]) return null;   // every shop weapon joined the balance (matchSetup)
  const id = S.kitDef.find((d, i) => sim.mechs[i].team === team)?.id ?? key;   // the team's kit id (cosmetics, AI roles)
  let def;
  try {   // a part the body shape refuses (no HP for a part): not buildable - the same answer on every peer
    def = prepareMech(id, built.mech, weapons, sim.rules.mech, sim.world.damage);
  } catch {
    return null;
  }
  // torso / legs slot weapons (capped like the world's: world.steelfront.ranges) and active abilities of the new parts
  prepareAuxWorld({ mechs: { [id]: def }, arena: { mechSpawns: [] }, steelfront: sim.world.steelfront },
    { auxWeapons: S.auxData, weapons: S.weaponData, mechs: { [id]: built.mech } }, 0, false);
  actDefOf(def, sim.world.act);
  def.modelLoadout = built.mech.modelLoadout;   // views: which V2 parts to draw (MechsView keyForDef)
  def.modelType = built.mech.model;
  def.shopKey = key;
  S.defs.set(key, def);
  return def;
}

/** Mounting of mech i ends without the part (death / reset) */
function endFit(sim, i) {
  const S = sim.shop;
  S.fitTicks[i] = 0;
  S.fitSlot[i] = NONE;
  sim.mechs[i].servicing = false;
}

/** The part being mounted on mech i is on: the mech is rebuilt from its new loadout (EV.SF_FITTED) */
function finishFit(sim, i) {
  const S = sim.shop;
  const slot = S.fitSlot[i], item = S.fitItem[i];
  endFit(sim, i);
  if (slot < 0) return;
  const base = i * SHOP_SLOT_COUNT;
  for (let k = 0; k < SHOP_SLOT_COUNT; k++) scratch4[k] = S.loadout[base + k];
  scratch4[slot] = item;
  const m = sim.mechs[i];
  const def = defFor(sim, m.team, scratch4);
  if (!def) return;
  S.loadout[base + slot] = item;
  S.changedTick = sim.tick;
  swapBody(sim, i, def, slot);
  const e = sim.events.push(EV.SF_FITTED, i, slot, 0, m.x, 0, m.z);
  if (e) e.d = item;
}

/**
 * Mech i gets definition `def` (one slot changed, `slot`; -1 = all): new arms (createMech), the parts of the other slots
 * keep their HP (at most the new maximum), the changed slot's parts and arm shield come full, an unchanged arm keeps its
 * weapon state. Slot weapons / abilities / active abilities start as after a respawn (the mech stands in its zone).
 * Allocates (a purchase).
 */
export function swapBody(sim, i, def, slot) {
  const S = sim.shop;
  const m = sim.mechs[i];
  const oldArms = m.arms;
  const arms = createMech({ ...m.spawn, def }, i).arms;
  for (const a of arms) {
    const ms = S.mountSlot[a.mount.index];
    if (slot < 0 || ms === slot) continue;
    const o = oldArms.find((x) => x.mount.index === a.mount.index && x.weapon.id === a.weapon.id);
    if (!o) continue;
    a.alive = o.alive; a.cooldown = o.cooldown; a.ammo = o.ammo; a.reloadTimer = o.reloadTimer;
    a.refillWait = o.refillWait; a.refillTimer = o.refillTimer;
  }
  for (let p = 0; p < def.parts.length; p++) {
    const max = def.parts[p].hp;
    m.partHp[p] = slot < 0 || S.partSlot[p] === slot ? max : Math.min(m.partHp[p], max);
  }
  for (let k = 0; k < def.mounts.length; k++) {
    const max = def.mounts[k].shieldHp;
    m.armShieldHp[k] = slot < 0 || S.mountSlot[k] === slot ? max : Math.min(m.armShieldHp[k], max);
  }
  setBody(sim, i, def, arms);
  lowerShields(m);
  m.maxHp = def.maxHp;
  sumHp(m);
  updateMobility(m, sim.world.damage);
  resetAbilities(m);
  resetAux(m);
  if (slot < 0 || slot === SLOT_LEGS || slot === SLOT_TORSO) resetActive(m);
}

/** Repair of every zone owner (end of the tick, steelfront.js stepSteelfront) */
export function repairShop(sim, dt) {
  const S = sim.shop;
  const R = S.rules;
  if (!(R.repairPerSecond > 0)) return;
  for (let z = 0; z < S.zones.length; z++) {
    const o = S.owner[z];
    if (o < 0) continue;
    const m = sim.mechs[o];
    if (m.alive) repairParts(sim, m, R.repairPerSecond, 1, R.armUsableAt, dt, EPS);
  }
}

// ---------------------------------------------------------------------------------------------------------------- bots

/**
 * [simple bots, full ones = C130] The part bot mech i buys next: for the slots of shop.botOrder in order, the best item
 * (highest tier, then price) of that slot's section that is better than the mounted one (higher tier, or the same tier
 * and dearer), affordable (or owned) and keeps the loadout valid (arm mass vs torso); shop.rangedFirst = the first arm slot
 * of the order takes only ranged weapon arms and a ranged arm is never swapped for a melee / shield arm. The first slot
 * with such an item wins. Returns (slot + 1) << 8 | item, 0 = nothing to buy. No allocation.
 */
export function botShopPick(sim, i) {
  return sim.shop ? botShopPlan(sim, i, null) : 0;
}

/** [C130] Ways a bot may prefer parts of the same tier (plan.prefer): price (C126), reach (range x DPS), HP */
export const BOT_PREFER = Object.freeze({ PRICE: 0, REACH: 1, HP: 2 });

/**
 * [C130] The full bots' purchase (MobaBrain): like botShopPick, with plan = null (C126 rules) or
 * { order: slot indexes, tiers: Uint8Array(SHOP_SECTIONS) bit mask of the tiers it may buy per section (bit t = tier t;
 *   0 = any), saveFirst: only ONE slot counts - the one whose next allowed step has the lowest tier (ties: the order), so
 *   every slot gets its T1 / T2 step before any T3; the bot saves for that step instead of spending on another slot,
 *   prefer: BOT_PREFER (tie-break within the best tier), ignoreMoney: the pick it wants even when it cannot pay it yet }.
 * A plan buys only real steps (at least the next allowed tier above the mounted part; a higher one when it can pay it).
 * The best tier of an allowed upgrade wins, then the preference. No allocation.
 */
export function botShopPlan(sim, i, plan) {
  const S = sim.shop;
  if (!S) return 0;
  const m = sim.mechs[i];
  const T = S.teams[m.team];
  if (!T) return 0;
  const money = plan?.ignoreMoney ? Infinity : sim.steelfront.money[i];
  const base = i * SHOP_SLOT_COUNT;
  const order = plan?.order ?? S.rules.botOrder;
  const tiers = plan?.tiers ?? null;
  const prefer = plan?.prefer ?? BOT_PREFER.PRICE;
  const allRanged = plan?.rangedArms === true;   // [C130 round 2] every arm slot: ranged weapon arms only
  // saveFirst: the slot whose next step has the lowest tier (first in the order on a tie)
  let focus = NONE;
  if (plan?.saveFirst) {
    let low = Infinity, arm = true;
    for (let o = 0; o < order.length; o++) {
      const slot = order[o];
      const isArm = SHOP_SLOT_SECTION[slot] === 'arm';
      const t = nextTierOf(sim, i, T, slot, tiers ? tiers[SECTION_INDEX[slot]] : 0, isArm && (allRanged || (S.rules.rangedFirst && arm)));
      if (isArm) arm = false;
      if (t >= 0 && t < low) { low = t; focus = slot; }
    }
    if (focus < 0) return 0;
  }
  let firstArm = true;
  for (let o = 0; o < order.length; o++) {
    const slot = order[o];
    const section = SHOP_SLOT_SECTION[slot];
    const mask = tiers ? tiers[SECTION_INDEX[slot]] : 0;
    const ranged = section === 'arm' && (allRanged || (S.rules.rangedFirst && firstArm));
    if (section === 'arm') firstArm = false;
    if (focus >= 0 && slot !== focus) continue;
    const cur = T.items[S.loadout[base + slot]];
    // [C130] a plan buys only real steps: at least the next allowed tier above the mounted one (or a higher one it can
    // pay - a step may be skipped), never the same tier again; -1 = no allowed step for this slot
    const target = plan ? nextTierOf(sim, i, T, slot, mask, ranged) : cur.tier;
    if (target < 0) continue;
    let best = NONE;
    for (let k = 0; k < T.items.length; k++) {
      const it = T.items[k];
      if (it.section !== section) continue;
      if (plan ? it.tier < target : !(it.tier > cur.tier || (it.tier === cur.tier && it.price > cur.price))) continue;
      if (mask !== 0 && (mask & (1 << it.tier)) === 0 && it.price > 0) continue;
      if ((ranged && !it.ranged) || (cur.ranged && !it.ranged && section === 'arm')) continue;
      if (!fitsMass(S, T, base, slot, it)) continue;
      if (!freeFor(sim, i, k, slot) && it.price > money) continue;
      const b = best >= 0 ? T.items[best] : null;
      if (!b || it.tier > b.tier || (it.tier === b.tier && preferred(it, b, prefer))) best = k;
    }
    if (best >= 0) return ((slot + 1) << ITEM_SHIFT) | best;
  }
  return 0;   // saveFirst: saving for the focus slot's next step
}

/** [C130] Does item `it` keep the hangar's mass rule in slot `slot` of the loadout at base (arm vs torso) */
function fitsMass(S, T, base, slot, it) {
  const compat = S.catalog.config?.compat?.armMassPerTorsoMass ?? Infinity;
  if (SHOP_SLOT_SECTION[slot] === 'arm') return !(it.mass > T.items[S.loadout[base + SLOT_TORSO]].mass * compat);
  if (slot === SLOT_TORSO) {
    return !(T.items[S.loadout[base + 2]].mass > it.mass * compat || T.items[S.loadout[base + 3]].mass > it.mass * compat);
  }
  return true;
}

const SECTION_INDEX = Object.freeze([0, 1, 2, 2]);   // slot -> SHOP_SECTIONS index (legs, torso, arm, arm)

/** [C130] Is item a better buy than item b of the same tier for this preference */
function preferred(a, b, prefer) {
  if (prefer === BOT_PREFER.REACH && a.reach !== b.reach) return a.reach > b.reach;
  if (prefer === BOT_PREFER.HP && a.hpScore !== b.hpScore) return a.hpScore > b.hpScore;
  return a.price > b.price;
}

/** [C130] Lowest allowed tier above the mounted part of mech i's slot that has a mountable item (money ignored); -1 none */
function nextTierOf(sim, i, T, slot, mask, ranged) {
  const S = sim.shop;
  const base = i * SHOP_SLOT_COUNT;
  const cur = T.items[S.loadout[base + slot]];
  const section = SHOP_SLOT_SECTION[slot];
  let tier = -1;
  for (let k = 0; k < T.items.length; k++) {
    const it = T.items[k];
    if (it.section !== section || it.tier <= cur.tier || (tier >= 0 && it.tier >= tier)) continue;
    if (mask !== 0 && (mask & (1 << it.tier)) === 0 && it.price > 0) continue;
    if ((ranged && !it.ranged) || (cur.ranged && !it.ranged && section === 'arm')) continue;
    if (!fitsMass(S, T, base, slot, it)) continue;
    tier = it.tier;
  }
  return tier;
}

/** [C130] Tiers of mech i's mounted parts: the lowest (kit level, e.g. "full T2") and their sum (jungle camps) - bots */
export function kitTiers(sim, i, out) {
  const S = sim.shop;
  out.min = 0; out.sum = 0;
  if (!S) return out;
  const T = S.teams[sim.mechs[i].team];
  if (!T) return out;
  let min = Infinity, sum = 0;
  for (let k = 0; k < SHOP_SLOT_COUNT; k++) {
    const t = T.items[S.loadout[i * SHOP_SLOT_COUNT + k]].tier;
    if (t < min) min = t;
    sum += t;
  }
  out.min = min; out.sum = sum;
  return out;
}

/** [C130] Price of a botShopPlan pick of mech i (0 = none / free) */
export function pickPrice(sim, i, p) {
  if (!sim.shop || p === 0) return 0;
  const T = sim.shop.teams[sim.mechs[i].team];
  const slot = (p >> ITEM_SHIFT) - 1, k = p & ITEM_MASK;
  return freeFor(sim, i, k, slot) ? 0 : T.items[k].price;
}

/** Decodes botShopPick: slot index (-1 none) / item */
export const pickSlot = (p) => (p >> ITEM_SHIFT) - 1;
export const pickItem = (p) => p & ITEM_MASK;

// ---------------------------------------------------------------------------------------------------------------- network / hash

/**
 * Network mirror (NetMirror): zone owners every snapshot; loadouts / inventory when the block came (d.loadouts): a changed
 * loadout rebuilds the mech like the host did (swapBody: the view sees the new definition; HP come with the snapshot).
 * Returns true when the own mech's definition changed (the client's prediction takes it).
 */
export function mirrorShop(sim, d, me = -1) {
  const S = sim.shop;
  if (!S || !d.present) return false;
  const nz = Math.min(S.zones.length, d.zoneCount);
  for (let z = 0; z < nz; z++) {
    S.owner[z] = d.owner[z];
  }
  S.zoneOf.fill(NONE);
  for (let z = 0; z < nz; z++) if (S.owner[z] >= 0 && S.owner[z] < S.zoneOf.length) S.zoneOf[S.owner[z]] = z;
  // [round 3] mounting: every snapshot lists the mechs mounting now (the panel's countdown / "mounting" row, local BUSY)
  S.fitTicks.fill(0);
  S.fitSlot.fill(NONE);
  for (let k = 0; k < (d.fitCount | 0); k++) {
    const i = d.fitMech[k];
    if (i >= S.fitTicks.length || d.fitSlot[k] >= SHOP_SLOT_COUNT) continue;
    S.fitSlot[i] = d.fitSlot[k];
    S.fitItem[i] = d.fitItem[k];
    S.fitTicks[i] = Math.max(1, Math.ceil(d.fitLeft[k] / sim.dt));
  }
  if (!d.loadouts) return false;
  let own = false;
  const n = Math.min(sim.mechs.length, d.mechCount);
  for (let i = 0; i < n; i++) {
    const T = S.teams[sim.mechs[i].team];
    if (!T) continue;
    for (let k = 0; k < S.maxItems; k++) {
      S.owned[i * S.maxItems + k] = k < 32 ? ((d.owned[i] >>> k) & 1) + ((d.owned2[i] >>> k) & 1) : 0;   // [round 3] copies
    }
    const base = i * SHOP_SLOT_COUNT;
    let changed = false;
    for (let k = 0; k < SHOP_SLOT_COUNT; k++) {
      const it = d.loadout[base + k];
      scratch4[k] = it < T.items.length && T.items[it].section === SHOP_SLOT_SECTION[k] ? it : S.loadout[base + k];
      if (scratch4[k] !== S.loadout[base + k]) changed = true;
    }
    if (!changed) continue;
    const def = defFor(sim, sim.mechs[i].team, scratch4);
    if (!def) continue;
    for (let k = 0; k < SHOP_SLOT_COUNT; k++) S.loadout[base + k] = scratch4[k];
    swapBody(sim, i, def, NONE);
    if (i === me) own = true;
  }
  return own;
}

/** State hash part (steelfront.js hashSteelfront) */
export function hashShop(sim, add) {
  const S = sim.shop;
  for (let z = 0; z < S.owner.length; z++) add(S.owner[z]);
  for (let i = 0; i < S.loadout.length; i++) add(S.loadout[i]);
  for (let i = 0; i < S.owned.length; i++) if (S.owned[i]) add(i * 4 + S.owned[i]);
  for (let i = 0; i < S.fitTicks.length; i++) { add(S.fitTicks[i]); add(S.fitSlot[i]); add(S.fitItem[i]); add(S.lastDeny[i]); }
}
