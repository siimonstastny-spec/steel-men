// STEEL MEN: Crew - who wears what in the coming arena round (block C18). Looks only: the simulation never sees this.
//
// The menu sets it right before it starts a round (MainMenu: local session = arenaOptions.cosmetics of buildSession, network =
// netCosmetics(start) of src/net/matchSetup.js), keyed by the balance mech id of each mech (crew_enemy_<mission>_<i>,
// crew_net_<i>, crew_player). MechsView reads it by sim.mechs[i].def.id when the arena did not hand it the cosmetics per mech
// index itself (models.cosmetics, see mechCosmeticsList and docs/notes/c18-cosmetics.md).
// Every round replaces the whole table, so nothing of an earlier round stays.
import { cleanCosmeticsShape } from './shape.js';

const ID_RE = /^[a-z0-9_-]{1,64}$/i;
let table = new Map();   // balance mech id -> { slot: id }

/** Replaces the table: byMechId = { <balance mech id>: { slot: id } } (null / {} = nobody wears anything) */
export function setMatchCosmetics(byMechId) {
  const next = new Map();
  if (byMechId && typeof byMechId === 'object') {
    for (const [mechId, map] of Object.entries(byMechId)) {
      const clean = ID_RE.test(mechId) ? cleanCosmeticsShape(map) : null;
      if (clean) next.set(mechId, Object.freeze(clean));
    }
  }
  table = next;
}

/** Cosmetics of a balance mech id in the current round ({ slot: id }, read only) or null */
export const matchCosmeticsFor = (mechId) => table.get(mechId) ?? null;

/** Everything of the current round as a plain object (tests, console) */
export const matchCosmeticsTable = () => Object.fromEntries(table);

/**
 * Cosmetics per mech index of a simulation (what ArenaView can pass to MechsView as models.cosmetics):
 * byMechId (default: the current table) looked up by sim.mechs[i].def.id; null where a mech wears nothing.
 */
export function mechCosmeticsList(sim, byMechId = null) {
  const get = byMechId ? (id) => (typeof id === 'string' && Object.hasOwn(byMechId, id) ? cleanCosmeticsShape(byMechId[id]) : null) : matchCosmeticsFor;
  return sim.mechs.map((m) => get(m.def?.id) ?? null);
}
