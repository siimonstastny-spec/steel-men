// Steel Men – mission heroes (DESIGN 7): a crew of one member placed by MissionSetup (unit.scnHero = slot), HP × heroHpMul
// (difficulty profile), at least profiles.json heroMinHp ([HHP1]), name from data/campaign/characters.json (nameKey), fallback = character id.
//   solo:  hero dies → state 'dead', defeat('heroDead') (not when heroes.<slot>.optional)
//   coop:  first fallen → 'wounded' (the unit is gone: evacuation, visual K7), the game goes on;
//          the second one → 'dead', defeat('heroesDead') (not when optional – [K7])
// Checked once per evaluation. Event `hero { slot, state, team, x, z }` on every change ([K7] x, z = where it fell).
import { SCENARIO } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { isLive } from './Zones.js';

const STATE_CODE = { alive: 1, wounded: 2, dead: 3, none: 0 };

export class Heroes {
  /** @param {import('./Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    this.slots = [];
    const def = sc.def;
    const mul = sc.diff?.heroHpMul ?? SCENARIO.heroHpMul;
    // [HHP1] minimum HP of a hero crew: no single attack of one mech kills it (profiles.json heroMinHp, tools/hero-hp-calc.ps1)
    const minHp = sc.data?.profiles?.heroMinHp ?? SCENARIO.heroMinHp;
    for (const slot of Object.keys(def.heroes ?? {}).sort()) {
      if (slot !== 'A' && !sc.coop) continue;
      const h = def.heroes[slot];
      const side = def.sides.find((s) => s.id === h?.side);
      const unit = this.#find(slot);
      const charId = h?.character ?? sc.data?.campaign?.heroes?.[slot] ?? slot;
      const entry = { slot, team: side ? side.team : -1, unit, state: unit ? 'alive' : 'none', charId, optional: !!h?.optional, x: null, z: null }; // [K7] x, z
      if (!unit) sc.warn(`hero ${slot}: unit not placed`);
      else this.#attach(unit, entry, mul, minHp);
      this.slots.push(entry);
    }
  }

  #find(slot) {
    const w = this.sc.world;
    for (const list of [w.crews, w.mechs]) for (const u of list) if (u.scnHero === slot) return u;
    return null;
  }

  #attach(unit, entry, mul, minHp) {
    unit.isHero = true;
    unit.heroSlot = entry.slot;
    unit.heroCharacter = entry.charId;
    // HP multiplier: kept on the unit as hpMul (Crew.applyResearch must re-apply it – see docs/notes/k1a-core.md)
    // [HHP1] maxHp = max(HP × heroHpMul, minHp) for a crew; a raised floor is kept as hpMul = minHp / base HP, so
    // applyResearch (stats.hp × hpMul) keeps it too
    if (!(unit.hpMul > 0)) {
      const base = unit.maxHp;
      const k = mul > 0 ? mul : 1;
      const floor = !unit.isMech && minHp > 0 ? minHp : 0;
      if (base > 0 && base * k < floor) {
        unit.hpMul = floor / base;
        unit.maxHp = floor;
        unit.hp = floor;
      } else if (k !== 1) {
        unit.hpMul = k;
        unit.maxHp *= k;
        unit.hp = unit.maxHp;
      }
    }
    const ch = this.sc.data?.characters?.[entry.charId];
    unit.nameIndex = null; // Crew.displayName then shows `name`
    unit.nameKey = ch?.nameKey ?? null;
    const text = ch?.nameKey ? t(ch.nameKey) : null; // display only, never read by the simulation
    unit.name = text && text !== ch.nameKey ? text : entry.charId;
  }

  stateOf(slot) { return this.slots.find((s) => s.slot === slot)?.state ?? 'none'; }

  /** Slot of the hero that belongs to this team (UI: own portrait), or null */
  slotOfTeam(team) { return this.slots.find((s) => s.team === team)?.slot ?? null; }

  /** The hero units (alive or not) in slot order */
  units(out, slot = null) {
    for (const s of this.slots) if (s.unit && (slot === null || s.slot === slot)) out.push(s.unit);
    return out;
  }

  update() {
    const sc = this.sc;
    for (const s of this.slots) {
      if (s.state !== 'alive' || isLive(s.unit)) continue;
      // [K7] where the hero fell (evacuation module, UI only – not hashed); a crew inside a mech / bay: the carrier's position
      const at = (s.unit.inside && s.unit.inside.position) || s.unit.position;
      s.x = at ? at.x : null;
      s.z = at ? at.z : null;
      const othersAlive = this.slots.some((o) => o !== s && o.state === 'alive');
      if (sc.coop && othersAlive) {
        s.state = 'wounded';
        this.#emit(s);
        continue;
      }
      s.state = 'dead';
      this.#emit(s);
      // [K7] an optional hero never ends the mission – co-op too (B is a copy of A, `optional` included); was: co-op ignored it
      if (s.optional) continue;
      sc.defeat(sc.coop && this.slots.length > 1 ? 'heroesDead' : 'heroDead');
    }
  }

  #emit(s) { this.sc.emit('hero', { slot: s.slot, state: s.state, team: s.team, x: s.x ?? null, z: s.z ?? null }); } // [K7] x, z

  snapshot() {
    return this.slots.map((s) => ({ slot: s.slot, team: s.team, state: s.state, character: s.charId, eid: s.unit?.eid ?? null,
      x: s.x ?? null, z: s.z ?? null })); // [K7] position of a wounded / dead hero, null while alive
  }

  hashInto(mix) {
    mix(this.slots.length);
    for (const s of this.slots) { mix(STATE_CODE[s.state] ?? 0); mix(s.unit?.eid ?? -1); }
  }
}
