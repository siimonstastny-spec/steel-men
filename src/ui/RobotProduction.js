// Steel Men – option grid pages of the robot production buildings (BuildMenu shows them for a finished,
// selected own building). A pure view: state comes from world.production / the part stock, buttons submit
// commands through BuildMenu.submit (src/game/commands/productionCommands.js):
//   • part factory (stats.produces 'part'): slot tabs, one button per part the faction may make
//     (Production.partOptions) → 'queuePart'; the finished part goes into the stock (simulation)
//   • assembly bay (stats.produces 'mech'): slot tabs, the stocked parts of the slot (arms may be left empty,
//     ROBOT_PRODUCTION.requiredSlots). The chosen loadout is UI state; the first pick sends 'setAssemblyDraft'
//     (no mech drives in for service meanwhile). "Assemble" sends 'queueMech' – the simulation takes the parts,
//     pays rules.mechAssembly and spawns the mech in front of the bay.
//   • service page while a mech is inside: 'serviceRepair' / 'serviceSwap' / 'serviceCancel' / 'serviceRelease'
//   • 3D hologram in every own bay (MechHologram): the mech being assembled ([CHASSIS] steel skeleton under the hologram,
//     the parts grow in one by one with the progress) or, while the bay is selected, the preview of the choice.
import { HUD, ROBOT_PRODUCTION, HOLOGRAM, ARMS, BAY_CREW, SHIFT_BATCH, PART_SALE, TEAMS } from '../config.js';
import { partIconUrl } from './IconRenderer.js';
import { bayCrewCount } from '../game/BayCrew.js';
import { weaponName } from './hudUtil.js';
import { partStats, mechStatsFromLoadout, mechAssemblyStats, raceName } from '../data/Stats.js';
import { parsePartKey } from '../data/PartKeys.js'; // [OL1-W2] part keys
import { t, partSetName } from '../i18n/i18n.js';
import { MECH_SLOTS, PART_SLOTS, ARM_SLOTS, partOptions, tierLockedParts, framePart, catalogSlot, stockedEntries, catalogEntry } from '../game/PartStock.js';
import { progressOf } from './ProductionQueue.js';
import { MechHologram, PartHologram } from '../units/MechHologram.js';
import { taskProgress, waitingMech, canRelease } from '../game/Repair.js';
import { localTeam } from '../core/LocalPlayer.js';
import { getSettings } from '../core/Profile.js';
import { uiId, UI_ID, hasUiHighlightPrefix } from './tutorialHighlight.js'; // [UPR2e] tutorial highlight ids (slot:, part:, btn:)

const PERCENT = 100;
/** [CHASSIS] Hologram slot without a part: only the skeleton stands there */
const EMPTY_SLOT = Object.freeze({ key: null, frame: true });

/** Service state of a bay as text: repairing / swapping with progress, stopped for lack of resources, idle */
export function serviceState(s) {
  const pct = Math.floor(taskProgress(s) * PERCENT);
  if (s.task?.type === 'repair') return t('service.repairing', { pct });
  if (s.task?.type === 'swap') return t('service.swapping', { part: t(`part.${s.task.slot}`), pct });
  if (s.stopped === 'noResources') return t('service.noResources');
  // The bay repairs the waiting mech by itself (Repair.js, no task): progress = HP share of its living parts
  if (!s.task && !s.stopped && s.mech?.damaged) return t('service.repairing', { pct: Math.floor(mechHpRatio(s.mech) * PERCENT) });
  return t('service.idle');
}

function mechHpRatio(mech) {
  let hp = 0;
  let max = 0;
  for (const key in mech.parts) {
    const p = mech.parts[key];
    if (!p?.alive) continue;
    hp += p.hp;
    max += p.maxHp;
  }
  return max > 0 ? hp / max : 1;
}

const TIME_DECIMALS = 1;
const SPEED_DECIMALS = 1;
const DPS_DECIMALS = 1;

export class RobotProduction {
  /**
   * @param {object} deps
   *   buildMenu  BuildMenu (submit, messages, producer ids, team / race / unlocks of the local player)
   *   catalog    part catalog (PartStock.loadPartCatalog)
   * (spawnMech is ignored – the simulation spawns assembled mechs, Production spawn.mech)
   */
  constructor({ buildMenu, catalog }) {
    Object.assign(this, { buildMenu, catalog });
    this.factorySlot = PART_SLOTS[0]; // legs | torso | 'arm' (one universal arm section)
    this.assemblySlot = MECH_SLOTS[0];
    this.serviceSlot = MECH_SLOTS[0];
    this.loadout = Object.fromEntries(MECH_SLOTS.map((s) => [s, null])); // chosen stocked part per slot
    this.leftEmpty = new Set();  // optional slots the player chose to leave empty (no arm)
    this.autoPick = null;        // settings.ui.autoPickParts in force (#syncPicks): free slots take stocked parts by themselves
    this.draftBay = null;        // bay of the player's last pick, until its choice ends (assembled / cancelled)
    this.draftSeen = false;      // the simulation has confirmed the draft of draftBay
    this.holograms = new Map();  // assembly bay structure -> MechHologram
    this.assemblyCache = new WeakMap(); // [ASM-V2] queue item -> { done, slots } of the assembly hologram
    this.preview = { slots: null, dirty: true, version: -1, team: null }; // preview hologram slots, kept while unchanged
    this.partHolograms = new Map(); // assembly bay structure -> PartHologram (part being mounted on a serviced mech)
    this.onOpenStock = null;     // [F1] set by main.js: () => stockWindow.open() (button "Part stock" in both panels)
    // Short notices of orders (e.g. a mech cannot drive into a bay that is assembling) go to the HUD message line
    buildMenu.input.notify = (text) => buildMenu.notify(text);
  }

  get team() { return this.buildMenu.team; }
  get race() { return this.buildMenu.race; }
  /** world.production – queues of all teams (read only here) */
  get queue() { return this.buildMenu.production; }
  get stock() { return this.buildMenu.economy.parts; }

  /**
   * Slot tabs. [UPR2e] id = slot:<slot> (tutorial highlight); ids = part ids reachable through the tab (partIds(slot) → string[]),
   * computed only while a tutorial highlight is active
   */
  #tabs(current, select, slots = MECH_SLOTS, partIds = null) {
    // part ids are listed only for a closed tab and only when a part:<slot>:… id of that slot is highlighted (no arrays otherwise)
    const lit = partIds !== null && hasUiHighlightPrefix(UI_ID.part);
    return slots.map((s) => ({ label: t(`part.${s}`), on: s === current, onClick: () => select(s), id: uiId('slot', s),
      ids: lit && s !== current && hasUiHighlightPrefix(`${UI_ID.part}${s}:`) ? partIds(s) : undefined }));
  }

  /** [UPR2e] Highlight id of a part cell: part:<slot>:<set> (slot as in the tabs: factory legs / torso / arm, mech slots in the bay) */
  #partId(slot, p) {
    const origin = this.#originOf(p.stats?.key ?? p.key); // [BUGV2-2] captured part kept apart; MechPart.key is its slot
    return uiId('part', `${slot}:${p.set}${p.fusionMaker ? `:${p.fusionMaker}` : ''}${origin ? `:${origin}` : ''}`);
  }

  /**
   * [OL1-W2] Faction a part key names when it is not the local faction's own part (captured), else null. Fusions and
   * parts without a race (Chassis) never show an origin.
   */
  #originOf(key) {
    const k = parsePartKey(key);
    return k && !k.maker && k.race && k.race !== this.race ? k.race : null;
  }

  /** [V2R-W2a] Display name of a catalog entry / mech part in a slot: a fusion carries its maker, an original just the
   *  set ([part names 2026-12-16] player name partSetName, never the raw set id) */
  #partName(p, slot) {
    const set = partSetName(p.set, p.kind ?? slot);
    if (p.fusionMaker) return t('part.fusionName', { set, maker: raceName(p.fusionMaker) });
    const origin = this.#originOf(p.stats?.key ?? p.key); // [BUGV2-2] catalog entry: key; MechPart: stats.key (its key is the slot)
    return origin ? t('part.capturedName', { set, race: raceName(origin) }) : set;
  }

  /** Catalog entry of a chosen part key, or null */
  #entryOf(slot, key) {
    return key ? catalogEntry(this.catalog, slot, key) : null;
  }

  /** [UPR2e] Ids of the parts a factory slot page offers (also the tier-locked ones, shown disabled) */
  #factoryPartIds(slot) {
    const ids = partOptions(this.catalog, slot, this.race, this.buildMenu.unlocks).map((p) => this.#partId(slot, p));
    for (const { entry: p } of tierLockedParts(this.catalog, slot, this.race, this.buildMenu.unlocks)) ids.push(this.#partId(slot, p));
    return ids;
  }

  /** [UPR2e] Ids of the stocked parts of a bay slot page */
  #stockedPartIds(slot) { return this.#stocked(slot).map((p) => this.#partId(slot, p)); }

  /** Stock / factory slot of a mech slot: both arms are the universal 'arm' */
  #stockSlot(slot) { return ARM_SLOTS.includes(slot) ? ARMS.slot : slot; }

  /** Rendered icon of a catalog part for a (factory or mech) slot in the local team's colour; undefined until ready (letters stay) */
  #iconUrl(p, slot) {
    const mechSlot = slot === ARMS.slot ? ARMS.canonicalSlot : slot;
    return partIconUrl(mechSlot, p.key, this.race, TEAMS[this.team]?.color) ?? undefined;
  }

  /** Tooltip of a part (stats of an arm do not depend on the side) */
  #partTip(p, slot) {
    const s = partStats(p.key, catalogSlot(slot), this.race);
    const weapons = (s.weapons ?? []).map((w) => weaponName(w.id)).join(', ');
    return [`${t(`part.${slot}`)}: ${this.#partName(p, slot)}`, t('grid.cost', { ore: s.cost?.ore ?? 0, energy: s.cost?.energy ?? 0 }),
      t('grid.time', { time: +(s.buildTime ?? 0).toFixed(TIME_DECIMALS) }), `HP ${s.hp ?? '–'}`, weapons,
      t('parts.inStock', { n: this.stock.count(this.team, p.key) })].filter(Boolean).join('\n');
  }

  /** [F1] Grid button that opens the part stock window (where parts are sold) */
  #stockItem() {
    return { id: uiId('btn', 'stock'), icon: PART_SALE.windowIcon, label: t('stock.open'), tip: t('stock.open.tip'), onClick: () => this.onOpenStock?.() };
  }

  #fullTip(producer) {
    return this.queue.isFull(producer) ? t('hud.queue.full', { max: HUD.production.maxQueue }) : '';
  }

  // ---------- part factory ----------

  factoryView(structure, title) {
    const producer = this.buildMenu.producerId(structure);
    const slot = this.factorySlot;
    const full = this.queue.isFull(producer);
    const items = partOptions(this.catalog, slot, this.race, this.buildMenu.unlocks).map((p) => ({
      id: this.#partId(slot, p), icon: p.set.slice(0, ROBOT_PRODUCTION.setIconLetters), iconUrl: this.#iconUrl(p, slot), label: this.#partName(p, slot), disabled: full,
      tip: [this.#partTip(p, slot), t('grid.shiftBatch', { n: SHIFT_BATCH.count }), this.#fullTip(producer)].filter(Boolean).join('\n'),
      onClick: (e) => this.#queuePart(structure, slot, p, e?.shift),
    }));
    // [A15] parts of a research tier not open yet: shown disabled with the reason (Stats.tierLocked)
    for (const { entry: p, tier } of tierLockedParts(this.catalog, slot, this.race, this.buildMenu.unlocks)) {
      items.push({
        id: this.#partId(slot, p), icon: p.set.slice(0, ROBOT_PRODUCTION.setIconLetters), iconUrl: this.#iconUrl(p, slot), label: this.#partName(p, slot), disabled: true,
        tip: [this.#partTip(p, slot), t('build.requiresTier', { tier })].filter(Boolean).join('\n'),
      });
    }
    items.push(this.#stockItem());
    return {
      title, items,
      tabs: this.#tabs(slot, (s) => { this.factorySlot = s;this.buildMenu.hud.refresh?.(); }, PART_SLOTS, (s) => this.#factoryPartIds(s)),
      summary: [
        { label: t('hud.queue.title'), value: `${this.queue.itemsOf(producer).length} / ${HUD.production.maxQueue}` },
        { label: t('parts.stock'), value: this.stock.total(this.team) },
      ],
    };
  }

  #queuePart(structure, slot, p, batch = false) {
    const cmd = { type: 'queuePart', producer: structure.eid, slot, key: p.key };
    if (batch) this.buildMenu.submitBatch(cmd); else this.buildMenu.submit(cmd);
  }

  // ---------- assembly bay ----------

  /** Stocked parts for a mech slot, as catalog entries ({ key, set }; arms: same list for both sides) */
  #stocked(slot) {
    return stockedEntries(this.catalog, catalogSlot(this.#stockSlot(slot)), this.stock, this.team);
  }

  /** Stock of a type left for `slot` once the other chosen slots (this.loadout) have taken theirs */
  #available(slot, key) {
    const taken = MECH_SLOTS.filter((s) => s !== slot && this.loadout[s] === key).length;
    return this.stock.count(this.team, key) - taken;
  }

  /** Slot that may stay empty (arms) */
  #optional(slot) { return !ROBOT_PRODUCTION.requiredSlots.includes(slot); }

  /**
   * Keeps the chosen parts valid: a slot whose part ran out takes the first stocked one (none without autoPick or
   * stock); an optional slot the player left empty stays empty.
   */
  #refreshLoadout() {
    this.#syncPicks();
    const used = new Map(); // stock key -> pieces already given to earlier slots (2 arms of a type need 2 in stock)
    const take = (key) => used.set(key, (used.get(key) ?? 0) + 1);
    const free = (key) => this.stock.count(this.team, key) - (used.get(key) ?? 0) > 0;
    for (const slot of MECH_SLOTS) {
      if (this.leftEmpty.has(slot)) { this.loadout[slot] = null; continue; }
      const key = this.loadout[slot];
      if (key && free(key)) { take(key); continue; }
      const next = this.autoPick ? this.#stocked(slot).find((p) => free(p.key)) : null;
      this.loadout[slot] = next ? next.key : null;
      if (next) take(next.key);
    }
  }

  /** Follows settings.ui.autoPickParts; without it the choice starts empty again once the mech is ordered or the draft dropped (per frame) */
  #syncPicks() {
    const auto = getSettings().ui?.autoPickParts ?? ROBOT_PRODUCTION.autoPickDefault;
    if (auto !== this.autoPick) {
      this.autoPick = auto;
      this.preview.dirty = true;
      if (!auto) this.#clearPicks();
    }
    if (!this.draftBay) return;
    if (this.draftBay.assemblyDraft) { this.draftSeen = true; return; }
    if (!this.draftSeen) return;   // the command has not run yet
    this.draftBay = null;
    if (!auto) this.#clearPicks();
  }

  #clearPicks() {
    for (const slot of MECH_SLOTS) this.loadout[slot] = null;
    this.leftEmpty.clear();
    this.preview.dirty = true;   // the panel follows with the next HUD refresh
  }

  /**
   * Player picks a part (or no arm) for the bay's next mech. The first pick starts the assembly of this bay
   * (structure.assemblyDraft): from then on no mech drives in for service until the assembly is done or the choice is
   * cancelled. Not allowed while a mech is serviced in the bay.
   */
  #choose(structure, slot, key) {
    if (structure.service) { this.buildMenu.notify(t('assembly.blockedByService')); return; }
    if (!structure.assemblyDraft) this.buildMenu.submit({ type: 'setAssemblyDraft', bay: structure.eid, on: true });
    if (this.draftBay !== structure) { this.draftBay = structure; this.draftSeen = false; }
    this.loadout[slot] = key;
    if (key) this.leftEmpty.delete(slot); else this.leftEmpty.add(slot);
    this.preview.dirty = true;
    this.buildMenu.hud.refresh?.();
  }

  /** Stats preview loadout: chosen parts; Chassis stands in for a missing required part, an empty arm stays empty */
  #previewLoadout() {
    return Object.fromEntries(MECH_SLOTS.map((s) => [s,
      this.loadout[s] ?? (this.#optional(s) ? null : framePart(this.catalog, s)?.key ?? null)]));
  }

  get #complete() { return ROBOT_PRODUCTION.requiredSlots.every((s) => this.loadout[s]); }

  assemblyView(structure, title) {
    if (structure.service) return this.#serviceView(structure, title);
    this.#refreshLoadout();
    const producer = this.buildMenu.producerId(structure);
    const slot = this.assemblySlot;
    const items = this.#stocked(slot).map((p) => {
      const left = this.#available(slot, p.key); // arms: one in stock cannot go on both sides
      const model = p.key;
      return {
        id: this.#partId(slot, p), icon: p.set.slice(0, ROBOT_PRODUCTION.setIconLetters), iconUrl: this.#iconUrl(p, slot), label: this.#partName(p, slot), on: this.loadout[slot] === model,
        disabled: left <= 0 && this.loadout[slot] !== model,
        tip: [this.#partTip(p, slot), left <= 0 && ARM_SLOTS.includes(slot) ? t('assembly.armOther') : ''].filter(Boolean).join('\n'),
        onClick: () => this.#choose(structure, slot, model),
      };
    });
    if (this.#optional(slot)) {
      items.unshift({ id: uiId('btn', 'noArm'), icon: ROBOT_PRODUCTION.noArmIcon, label: t('assembly.noArm'), on: !this.loadout[slot],
        tip: t('assembly.noArm.tip'), onClick: () => this.#choose(structure, slot, null) });
    }
    if (structure.assemblyDraft) { // the started choice can be dropped – the bay is free for service again
      items.unshift({ id: uiId('btn', 'clearDraft'), icon: ROBOT_PRODUCTION.serviceIcons.stop, label: t('assembly.clearDraft'), tip: t('assembly.clearDraft.tip'),
        onClick: () => this.buildMenu.submit({ type: 'setAssemblyDraft', bay: structure.eid, on: false }) });
    }
    items.push(...this.#gatherItems(structure)); // [R4] stance of new mechs, clear rally
    items.push(this.#releaseCrewItem(structure)); // [N2]
    items.push(this.#stockItem()); // [F1]
    const full = this.queue.isFull(producer);
    const complete = this.#complete;
    return {
      title, items,
      tabs: this.#tabs(slot, (s) => { this.assemblySlot = s; this.buildMenu.hud.refresh?.(); }, MECH_SLOTS, (s) => this.#stockedPartIds(s)),
      summary: this.#summaryRows(producer, structure),
      action: {
        id: uiId('btn', 'assemble'),
        label: full ? t('hud.queue.full', { max: HUD.production.maxQueue }) : t('assembly.start'),
        tip: complete ? t('assembly.start.tip') : t('assembly.missing'),
        disabled: full || !complete, onClick: () => this.#queueMech(structure),
      },
    };
  }

  #summaryRows(producer, structure) {
    const preview = this.#previewLoadout();
    const rows = MECH_SLOTS.map((s) => {
      const chosen = this.#entryOf(s, this.loadout[s]);
      if (chosen) return { label: t(`part.${s}`), value: this.#partName(chosen, s) };
      return this.#optional(s)
        ? { label: t(`part.${s}`), value: t('assembly.noArm') }
        : { label: t(`part.${s}`), value: t('assembly.frameMissing'), warn: true };
    });
    if (ROBOT_PRODUCTION.requiredSlots.every((s) => preview[s])) {
      const m = mechStatsFromLoadout(preview, this.race);
      rows.push(
        { label: t('summary.hp'), value: m.hp },
        { label: t('summary.speed'), value: `${m.mobility.moveSpeed.toFixed(SPEED_DECIMALS)} u/s` },
        { label: t('summary.load'), value: `${m.carriedMass} / ${m.loadCapacity}`, warn: m.overloaded },
        { label: t('summary.dps'), value: m.dps.toFixed(DPS_DECIMALS) },
      );
    }
    const a = mechAssemblyStats(this.race);
    rows.push(
      { label: t('assembly.cost'), value: t('grid.cost', { ore: a.cost.ore ?? 0, energy: a.cost.energy ?? 0 }) },
      { label: t('assembly.time'), value: t('grid.time', { time: +a.buildTime.toFixed(TIME_DECIMALS) }) },
      { label: t('hud.queue.title'), value: `${this.queue.itemsOf(producer).length} / ${HUD.production.maxQueue}` },
    );
    const waiting = waitingMech(structure);
    if (waiting) rows.push({ label: t('service.waiting'), value: waiting.name, warn: true });
    rows.push(this.#crewRow(structure)); // [N2]
    rows.push(...this.buildMenu.gatherSummary(structure)); // [R4]
    return rows;
  }

  // ---------- [N2] crews waiting in the bay (src/game/BayCrew.js) ----------

  /** Summary row: crews in the bay / capacity (warn when none – a new mech would come out inactive) */
  #crewRow(structure) {
    const n = bayCrewCount(structure);
    return { label: t('bayCrew.title'), value: `${n} / ${BAY_CREW.capacity}`, warn: n === 0 };
  }

  /** [UPR2e] BuildMenu.gatherItems (stance of new units, clear rally) with tutorial ids – BuildMenu itself sets none */
  #gatherItems(structure) {
    const items = this.buildMenu.gatherItems(structure);
    if (items[0]) items[0].id = uiId('btn', 'stance');
    if (items[1]) items[1].id = uiId('btn', 'clearRally');
    return items;
  }

  /** Grid button: every waiting crew walks out ('releaseBayCrew') */
  #releaseCrewItem(structure) {
    const n = bayCrewCount(structure);
    return {
      id: uiId('btn', 'releaseCrew'),
      icon: BAY_CREW.releaseIcon, label: t('bayCrew.release'), disabled: n === 0,
      tip: t(n ? 'bayCrew.release.tip' : 'bayCrew.empty'),
      onClick: () => this.buildMenu.submit({ type: 'releaseBayCrew', bay: structure.eid }),
    };
  }

  // ---------- service of a mech in the bay (src/game/Repair.js) ----------

  /** Bay page while a mech is inside: repair / interrupt, parts of the slot to swap in, release */
  #serviceView(structure, title) {
    const s = structure.service;
    const mech = s.mech;
    const slot = this.serviceSlot;
    const task = s.task;
    const icons = ROBOT_PRODUCTION.serviceIcons;
    const locked = Boolean(task?.mounting);
    const mounted = mech.parts[slot] ?? null;
    const items = [task
      ? { id: uiId('btn', 'serviceStop'), icon: icons.stop, label: t('service.stop'), tip: t('service.stop.tip'), disabled: locked, onClick: () => this.#act(structure, { type: 'serviceCancel' }) }
      : { id: uiId('btn', 'serviceRepair'), icon: icons.repair, label: t('service.repair'), tip: t('service.repair.tip'), disabled: !mech.damaged,
        onClick: () => this.#act(structure, { type: 'serviceRepair' }) }];
    if (this.#optional(slot) && mounted) {
      items.push({ id: uiId('btn', 'removeArm'), icon: icons.removeArm, label: t('service.removeArm'), tip: t('service.removeArm.tip'), disabled: locked,
        on: task?.type === 'swap' && task.slot === slot && !task.key, onClick: () => this.#act(structure, { type: 'serviceSwap', slot, key: null }) });
    }
    for (const p of this.#stocked(slot)) {
      const model = p.key; // arms from the shared stock (an arm key has no side)
      items.push({
        id: this.#partId(slot, p), icon: p.set.slice(0, ROBOT_PRODUCTION.setIconLetters), iconUrl: this.#iconUrl(p, slot), label: this.#partName(p, slot),
        on: task?.type === 'swap' && task.slot === slot && task.key === model,
        disabled: locked || mounted?.stats.key === model,
        tip: [this.#partTip(p, slot), t(mounted ? 'service.swap.tip' : 'service.mount.tip')].join('\n'),
        onClick: () => this.#act(structure, { type: 'serviceSwap', slot, key: model }),
      });
    }
    const rows = [{ label: mech.name, value: serviceState(s) }, { label: t('assembly.blockedByService'), value: '', warn: true }];
    for (const sl of MECH_SLOTS) {
      const p = mech.parts[sl];
      rows.push(p
        ? { label: t(`part.${sl}`), value: `${this.#partName(p, sl)} ${Math.round((p.hp / p.maxHp) * PERCENT)} %`, warn: p.hp < p.maxHp }
        : { label: t(`part.${sl}`), value: t('part.missing'), warn: true });
    }
    rows.push({ label: t('parts.stock'), value: this.stock.total(this.team) });
    rows.push(this.#crewRow(structure)); // [N2] the crew queue is independent of the service
    items.push(this.#releaseCrewItem(structure));
    return {
      title: t('service.title', { name: title }), items,
      tabs: this.#tabs(slot, (sl) => { this.serviceSlot = sl; this.buildMenu.hud.refresh?.(); }, MECH_SLOTS, (s) => this.#stockedPartIds(s)),
      summary: rows,
      // No release during a part swap (Repair.canRelease): it has to finish or be interrupted first
      action: { id: uiId('btn', 'serviceRelease'), label: t('service.release'), disabled: !canRelease(structure),
        tip: t(canRelease(structure) ? 'service.release.tip' : 'service.release.blocked'), onClick: () => this.#act(structure, { type: 'serviceRelease' }) },
    };
  }

  /** Service command for the bay (src/game/Repair.js runs it in the simulation) */
  #act(structure, cmd) { this.buildMenu.submit({ ...cmd, bay: structure.eid }); }

  #queueMech(structure) {
    if (structure.service) { this.buildMenu.notify(t('assembly.blockedByService')); return; }
    if (!this.#complete) return;
    // The simulation takes the parts, pays and clears the bay's draft (Production 'queueMech')
    this.buildMenu.submit({ type: 'queueMech', producer: structure.eid, loadout: { ...this.loadout } });
  }

  // ---------- hologram in the bay ----------

  /** Per frame (BuildMenu.update): hologram of every own assembly bay */
  update(dt) {
    const world = this.buildMenu.world;
    const production = this.queue;
    if (!production) return;
    this.#syncPicks();
    const selected = this.buildMenu.input.selectedStructure;
    for (const s of world.structures) {
      if (s.destroyed || !s.produces.includes('mech')) continue;
      if (s.team !== this.team) { this.#foreignHologram(s, dt); continue; }
      const item = production.itemsOf(this.buildMenu.producerId(s))[0];
      // (s.assemblyBusy – no mech drives in for service – is kept by the simulation, Production.update)
      // A serviced mech stands in the bay itself: no mech hologram, only the part being mounted (#servicePart)
      const slots = s.service ? null
        : item?.kind === 'mech' ? this.#assemblySlots(item) : s === selected ? this.#previewSlots() : null;
      const holo = slots ? this.#hologramOf(s) : this.holograms.get(s);
      if (slots) holo.show(slots, item?.kind === 'mech' ? this.#assembledParts(item) : 0); else holo?.hide();
      holo?.update(dt);
      this.#servicePart(s, dt);
    }
    for (const [s, holo] of this.holograms) {
      if (s.destroyed || s.removed) { holo.dispose(); this.holograms.delete(s); }
    }
    for (const [s, holo] of this.partHolograms) {
      if (s.destroyed || s.removed) { holo.dispose(); this.partHolograms.delete(s); }
    }
  }

  /**
   * Hologram of another team's bay [reminder 16]: only the mech being assembled (no preview, no service), and only
   * while the local player sees the building (fog of the local team). Display only – nothing here touches the simulation.
   */
  #foreignHologram(s, dt) {
    const fog = this.buildMenu.world.fog;
    const item = this.queue.itemsOf(this.buildMenu.producerId(s))[0];
    const seen = item?.kind === 'mech' && item.loadout && (!fog || fog.canTeamSee(localTeam(), s));
    const holo = seen ? this.#hologramOf(s) : this.holograms.get(s);
    if (!holo) return;
    holo.seenByLocal = Boolean(seen);
    if (seen) holo.show(this.#assemblySlots(item), this.#assembledParts(item)); else holo.hide();
    holo.update(dt);
  }

  /** Part being swapped onto the serviced mech: hologram in its slot until it is mounted (a removed arm shows none) */
  #servicePart(s, dt) {
    const task = s.service?.task;
    const swap = task?.type === 'swap' && task.key ? task : null;
    let holo = this.partHolograms.get(s);
    if (!swap) { holo?.hide(); return; }
    if (!holo) { holo = new PartHologram(); this.partHolograms.set(s, holo); }
    holo.show(s.service.mech, swap.slot, swap.key, { mounting: swap.mounting });
    holo.update(dt);
  }

  /**
   * [ASM-V2] Mech being assembled: the chosen parts are hologram, and turn real one by one (MECH_SLOTS order: legs → torso →
   * arms) over HOLOGRAM.assembly.buildShare of the time; after that the finished mech stands without hologram until it
   * leaves. [CHASSIS] The steel skeleton stands in every slot not built yet (MechHologram), in an arm left empty until the
   * last part is done; `grow` = the part being built now.
   */
  #assemblySlots(item) {
    const { loadout } = item; // sim queue item of kind 'mech'
    const done = Math.floor(this.#assembledParts(item));
    const cached = this.assemblyCache.get(item); // [ASM-V2] rebuilt only when another part turns real (called per frame)
    if (cached && cached.done === done) return cached.slots;
    const parts = MECH_SLOTS.filter((s) => loadout[s]);
    const slots = Object.fromEntries(MECH_SLOTS.map((s) => {
      const i = parts.indexOf(s);
      if (i < 0) return [s, done < parts.length ? EMPTY_SLOT : null];
      return [s, { key: loadout[s], frame: false, real: i < done, grow: i === done }];
    }));
    this.assemblyCache.set(item, { done, slots });
    return slots;
  }

  /** [CHASSIS] Parts of the assembled mech built so far, with the share of the one being built (from the real progress; per frame) */
  #assembledParts(item) {
    let n = 0;
    for (let i = 0; i < MECH_SLOTS.length; i++) if (item.loadout[MECH_SLOTS[i]]) n++;
    return Math.min(n, (progressOf(item) * n) / HOLOGRAM.assembly.buildShare);
  }

  /** [ASM-V2] Releases the bay holograms and their real parts (new match / page teardown) */
  dispose() {
    for (const holo of this.holograms.values()) holo.dispose();
    this.holograms.clear();
    for (const holo of this.partHolograms.values()) holo.dispose();
    this.partHolograms.clear();
  }

  /** Preview of the current choice while the bay is selected: chosen parts, [CHASSIS] the bare skeleton where none is chosen */
  #previewSlots() {
    // called every frame while a bay is selected: rebuilt only after a pick or a stock change (PartStock.version)
    const p = this.preview;
    if (p.slots && !p.dirty && p.version === this.stock.version && p.team === this.team) return p.slots;
    this.#refreshLoadout();
    p.slots = Object.fromEntries(MECH_SLOTS.map((s) => [s,
      this.loadout[s] ? { key: this.loadout[s], frame: false } : EMPTY_SLOT]));
    p.dirty = false;
    p.version = this.stock.version;
    p.team = this.team;
    return p.slots;
  }

  #hologramOf(s) {
    let holo = this.holograms.get(s);
    if (holo && holo.owner !== s.team) { // [BUGV2-2/3] bay taken over: new owner's race and colour, rebuild
      holo.owner = s.team;
      holo.race = this.buildMenu.world.production?.raceOf?.(s.team) ?? s.race ?? null;
      holo.invalidate();
    }
    if (!holo) {
      holo = new MechHologram();
      holo.owner = s.team;
      holo.race = this.buildMenu.world.production?.raceOf?.(s.team) ?? s.race ?? null; // [BUGV2-2/3] race of the mechs it makes
      holo.position.set(s.position.x, s.position.y + (s.bodyHeight ?? 0) + HOLOGRAM.heightOffset, s.position.z);
      holo.rotation.y = s.rotation.y;
      this.buildMenu.world.scene.add(holo);
      this.holograms.set(s, holo);
    }
    return holo;
  }
}
