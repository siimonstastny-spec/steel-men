// Steel Men AI – [K3a] fortress rebuild (campaign mode fortress, docs/notes/k3a-ai.md).
// The team's buildings in the area at the mission start are the wanted state (slots: id, spot, yaw) – from the
// scenario snapshot `world.scenario.k3a.initialStructuresOf(team)` (save restore / AI takeover safe); without it the
// own buildings at the AI's first look. A slot without a live own building of that id near its spot is rebuilt at the same spot with the same yaw
// (Construction.place → placeStructure command), one at a time within the difficulty's parallel builds; the cost
// is kept from other spending (CampaignMode.buildReserve → Construction #reserve). Repairs: Maintenance with
// difficulty.repair.buildingBelow from the profile (repairBelow). No-op in every other mode.
// Outside the simulation like every AI manager: reads state, acts through ai.issue; no randomness.
import { AI } from '../../config.js';
import { resolve } from '../../game/commands/CommandBus.js';
import { checkRules, quantizeYaw } from '../../game/commands/buildCommands.js';
import { unitStats } from '../../data/Stats.js';
import { alive } from '../util.js';

/** An own building of the slot's id this close to the spot fills the slot (u) */
const SLOT_MATCH = AI.campaign.slotMatch;
/** A slot whose rebuild was refused / failed waits this long before the next try (s), unless the profile says otherwise */
const RETRY_SECONDS = AI.campaign.rebuildRetry;
/** A slot's rebuild is logged on the first try and every AI_NOTE_EVERY tries (refused spots retry for ever) */
const AI_NOTE_EVERY = 10;

export class FortressManager {
  /** @param {import('../AiPlayer.js').AiPlayer} ai */
  constructor(ai) {
    this.ai = ai;
    this.slots = null;   // [{ unitId, x, z, yaw, eid, retryAt, tries }]
    this.why = '-';      // what the next rebuild waits for (status)
    this.rebuilt = 0;    // rebuild placements sent
  }

  think(now) {
    const ai = this.ai;
    const c = ai.campaign;
    if (!c?.rebuilds) { if (c) c.buildReserve = null; return; }
    const own = ai.perception.own;
    if (!this.slots) {
      const start = c.startStructures();
      if (start) this.#recordStart(c, start);
      else if (own.structures.length) this.#record(c, own);
      else return;
    }
    c.buildReserve = null;
    const con = ai.construction;
    if (!con) return;
    let missing = 0;
    let started = false;
    for (const slot of this.slots) {
      if (this.#standing(slot, own) || this.#pending(slot, con)) continue;
      missing++;
      if (started || now < slot.retryAt) continue;
      if (con.activeBuilds >= ai.diff.parallelBuilds) { this.why = 'slots'; started = true; continue; }
      started = this.#start(slot, con, now); // true also when it waits (money / builder): one slot at a time, in order
    }
    if (!missing) this.why = '-';
  }

  /**
   * Slots = the team's buildings at the mission start in the area (scenario snapshot { unitId, x, z, yaw }; the same
   * after a save restore / AI takeover, so buildings lost before the AI existed are rebuilt too). Ids without
   * structure stats (entities) and wall pieces are left out.
   */
  #recordStart(c, list) {
    const { team, race } = this.ai;
    this.slots = [];
    for (const s of list) {
      const stats = unitStats('structures', s.unitId, race, team);
      if (!stats || stats.placement || !c.inArea(s.x, s.z)) continue;
      this.slots.push({ unitId: s.unitId, x: s.x, z: s.z, yaw: s.yaw ?? 0, eid: null, retryAt: 0, tries: 0 });
    }
    this.ai.note(`fortress: ${this.slots.length} buildings to keep (mission start)`);
  }

  /** Fallback without the snapshot: own buildings in the area at the first look (not entities, wall pieces, turrets on posts) */
  #record(c, own) {
    this.slots = [];
    for (const s of own.structures) {
      if (s.isEntity || s.stats?.placement || s.post) continue;
      if (!c.inArea(s.position.x, s.position.z)) continue;
      this.slots.push({ unitId: s.unitId, x: s.position.x, z: s.position.z, yaw: s.rotation?.y ?? 0, eid: s.eid, retryAt: 0, tries: 0 });
    }
    this.ai.note(`fortress: ${this.slots.length} buildings to keep`);
  }

  #standing(slot, own) {
    if (slot.eid !== null) {
      const u = resolve(this.ai.world, slot.eid);
      if (u && alive(u) && u.team === this.ai.team && u.unitId === slot.unitId) return true;
      slot.eid = null;
    }
    for (const s of own.structures) {
      if (s.unitId !== slot.unitId || Math.hypot(s.position.x - slot.x, s.position.z - slot.z) > SLOT_MATCH) continue;
      slot.eid = s.eid;
      return true;
    }
    return false;
  }

  #pending(slot, con) {
    return con.pending.some((p) => p.unitId === slot.unitId && Math.hypot(p.x - slot.x, p.z - slot.z) <= SLOT_MATCH);
  }

  /** @returns {boolean} true = this slot started or holds the turn (waits for money / a builder) */
  #start(slot, con, now) {
    const ai = this.ai;
    const { team, race } = ai;
    const retry = ai.campaign.params.rebuildRetry ?? RETRY_SECONDS;
    const stats = unitStats('structures', slot.unitId, race, team);
    const rule = checkRules(ai.world, team, race, slot.unitId, stats);
    if (rule) { // e.g. its requirement is not standing yet: the slots before it come first
      slot.retryAt = now + retry;
      this.why = `${slot.unitId}: ${rule}`;
      return false;
    }
    const eco = ai.world.economy;
    if (!eco.canAfford(team, stats.cost ?? {})) {
      ai.campaign.buildReserve = stats.cost ?? null;
      this.why = `${slot.unitId}: money`;
      return true;
    }
    const builder = con.idleBuilders(slot)[0];
    if (!builder) {
      con.builderWantedAt = now; // Maintenance gives a repairing truck back
      this.why = `${slot.unitId}: no builder`;
      return true;
    }
    slot.retryAt = now + retry;
    slot.tries++;
    this.rebuilt++;
    this.why = `${slot.unitId}: placed`;
    con.place(slot.unitId, { x: slot.x, z: slot.z, yaw: quantizeYaw(slot.yaw) }, builder, now, 'structure');
    if (slot.tries === 1 || slot.tries % AI_NOTE_EVERY === 0) ai.note(`fortress: rebuild ${slot.unitId} (try ${slot.tries})`);
    return true;
  }

  /** Console: "slots 5, rebuilt 2, money" */
  summary() {
    return this.slots ? `slots ${this.slots.length}, rebuilt ${this.rebuilt}${this.why !== '-' ? `, ${this.why}` : ''}` : 'slots -';
  }
}
