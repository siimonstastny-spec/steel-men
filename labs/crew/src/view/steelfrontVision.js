// STEEL MEN: Crew - what a Steelfront team sees (block C127): the minimap's fog (src/view/SteelfrontMinimap.js) and the
// HUD's "did we see the boss die" (src/view/HudSteelfront.js). View side only: it reads the simulation (or a network
// mirror) and never changes it; no DOM, no three.js - dev/steelfront-ui-test.js runs it headless.
//
// Rule (user 2026-12-15): the own team, its structures and tanks always show; an enemy mech, wave tank or structure only
// while at least one own living mech, wave tank or standing structure has it within its sight (STEELFRONT_MINIMAP.sight
// by observer kind) and a free line to it: castSegment against the static world (TEAM.NONE = ground, walls, obstacles,
// structure boxes, bunker barriers / roofs - never through the jungle walls). Within closeSight no ray is needed.
// - The rays are spread over frames: step(rays) checks the enemy targets round robin until `rays` rays were cast this
//   call (a target's own check is finished even past it; each target at most maxRaysPerTarget observers). A target keeps
//   its last answer until its next check.
// - Structures: `known` = seen at least once (then drawn dim with its last known state when not seen now); a destroyed
//   enemy structure counts known + destroyed at once (its fall is public: EV.SF_DESTROYED, the HUD pips).
// - seesPoint(x, y, z) answers at once (the HUD at an event, e.g. a boss killed by the enemy team).
// No allocation per call (scratch hit + typed arrays made in the constructor).
//
//   const v = new SteelfrontVision(sim, team, STEELFRONT_MINIMAP);
//   per frame: v.step(rays);   v.mechVisible(i), v.unitVisible(i), v.structureVisible(k), v.structureKnown(k),
//   v.structureKnownAlive(k);   v.seesPoint(x, y, z);   v.reset() (new round)

import { castSegment, createHit } from '../sim/raycast.js';
import { SURFACE } from '../sim/events.js';
import { TEAM } from '../sim/world.js';
import { groundAt } from '../sim/barriers.js';

/** Target kinds (tKind) */
export const VIS_KIND = Object.freeze({ MECH: 0, UNIT: 1, STRUCTURE: 2 });

const hit = createHit();
const eye = { x: 0, y: 0, z: 0 };
const EPS = 1e-6;

export class SteelfrontVision {
  /**
   * @param {object} sim  ArenaSim or a network mirror with sim.steelfront
   * @param {number} team the viewing team
   * @param {object} cfg  STEELFRONT_MINIMAP (sight, closeSight, eyeHeight, eyeEdge, maxRaysPerTarget)
   */
  constructor(sim, team, cfg) {
    this.sim = sim;
    this.team = team;
    this.cfg = cfg;
    const mechs = sim.mechs;
    const units = sim.vehicles?.waves ? sim.vehicles.list : [];   // wave tanks only (a campaign pool never in Steelfront)
    const list = sim.steelfront?.list ?? [];
    // enemy targets in a fixed order: mechs, units, structures (indices into their own lists)
    const kinds = [], idx = [];
    for (let i = 0; i < mechs.length; i++) if (mechs[i].team !== team) { kinds.push(VIS_KIND.MECH); idx.push(i); }
    for (let i = 0; i < units.length; i++) if (units[i].team !== team) { kinds.push(VIS_KIND.UNIT); idx.push(i); }
    for (let i = 0; i < list.length; i++) if (list[i].team !== team) { kinds.push(VIS_KIND.STRUCTURE); idx.push(i); }
    this.count = kinds.length;
    this.tKind = Uint8Array.from(kinds);
    this.tIndex = Int32Array.from(idx);
    // per list index (not per target): answers the minimap / HUD read
    this.mechVis = new Uint8Array(mechs.length);
    this.unitVis = new Uint8Array(units.length);
    this.structVis = new Uint8Array(list.length);
    this.structKnown = new Uint8Array(list.length);
    this.structKnownAlive = new Uint8Array(list.length);
    this.cursor = 0;
    this.rays = 0;           // rays cast by the last step (tests / performance readout)
    this.raysTotal = 0;
    this.reset();
  }

  /** New round: nothing seen, own structures known */
  reset() {
    this.mechVis.fill(0); this.unitVis.fill(0); this.structVis.fill(0);
    this.structKnown.fill(0); this.structKnownAlive.fill(0);
    const list = this.sim.steelfront?.list ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].team !== this.team) continue;
      this.structKnown[i] = 1; this.structKnownAlive[i] = 1; this.structVis[i] = 1;
    }
    this.cursor = 0;
  }

  mechVisible(i) { return this.mechVis[i] === 1; }
  unitVisible(i) { return this.unitVis[i] === 1; }
  structureVisible(k) { return this.structVis[k] === 1; }
  structureKnown(k) { return this.structKnown[k] === 1; }
  structureKnownAlive(k) { return this.structKnownAlive[k] === 1; }

  /**
   * Checks enemy targets round robin until `rays` rays were cast (or every target once). Own structures follow their
   * simulation state at once (always known).
   */
  step(rays) {
    const list = this.sim.steelfront?.list ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].team !== this.team) continue;
      this.structKnownAlive[i] = list[i].alive ? 1 : 0;
    }
    this.rays = 0;
    const n = this.count;
    for (let done = 0; done < n && this.rays < rays; done++) {
      const t = this.cursor;
      this.cursor = t + 1 >= n ? 0 : t + 1;
      this.checkTarget(t);
    }
    this.raysTotal += this.rays;
  }

  /** Target t now: its answer into the per-list arrays */
  checkTarget(t) {
    const sim = this.sim;
    const kind = this.tKind[t], i = this.tIndex[t];
    if (kind === VIS_KIND.MECH) {
      const m = sim.mechs[i];
      if (!m.alive || m.offstage || m.arriving > 0) { this.mechVis[i] = 0; return; }
      const y = groundAt(sim.world.arena, m.x, m.z) + (m.alt ?? 0) + m.def.aimY;
      this.mechVis[i] = this.sees(m.x, y, m.z, -1) ? 1 : 0;
      return;
    }
    if (kind === VIS_KIND.UNIT) {
      const v = sim.vehicles.list[i];
      if (!v.alive || v.offstage) { this.unitVis[i] = 0; return; }
      this.unitVis[i] = this.sees(v.x, v.y + v.def.aimY, v.z, -1) ? 1 : 0;
      return;
    }
    const s = sim.steelfront.list[i];
    if (!s.alive) {   // public: known destroyed
      this.structVis[i] = 0; this.structKnown[i] = 1; this.structKnownAlive[i] = 0;
      return;
    }
    const seen = this.sees(s.x, s.type.h / 2, s.z, i);
    this.structVis[i] = seen ? 1 : 0;
    if (seen) { this.structKnown[i] = 1; this.structKnownAlive[i] = 1; }
  }

  /** Does the own team see the point (x, y, z) now? (no target structure: every hit blocks) */
  seesPoint(x, y, z) { return this.sees(x, y, z, -1); }

  /**
   * Any own observer within its sight with a free line to (x, y, z). structure >= 0 = the point is that structure's
   * centre: a ray ending on its own box counts as free.
   */
  sees(x, y, z, structure) {
    const sim = this.sim, cfg = this.cfg, team = this.team;
    const close2 = cfg.closeSight * cfg.closeSight;
    let budget = cfg.maxRaysPerTarget;
    const mechs = sim.mechs;
    const r2m = cfg.sight.mech * cfg.sight.mech;
    for (let i = 0; i < mechs.length && budget > 0; i++) {
      const m = mechs[i];
      if (m.team !== team || !m.alive || m.offstage || m.arriving > 0) continue;
      const dx = x - m.x, dz = z - m.z, d2 = dx * dx + dz * dz;
      if (d2 > r2m) continue;
      if (d2 <= close2) return true;
      eye.x = m.x; eye.z = m.z; eye.y = groundAt(sim.world.arena, m.x, m.z) + (m.alt ?? 0) + m.def.aimY;
      budget--;
      if (this.free(x, y, z, structure)) return true;
    }
    const vs = sim.vehicles?.waves ? sim.vehicles.list : null;
    if (vs) {
      const r2u = cfg.sight.unit * cfg.sight.unit;
      for (let i = 0; i < vs.length && budget > 0; i++) {
        const v = vs[i];
        if (v.team !== team || !v.alive || v.offstage) continue;
        const dx = x - v.x, dz = z - v.z, d2 = dx * dx + dz * dz;
        if (d2 > r2u) continue;
        if (d2 <= close2) return true;
        eye.x = v.x; eye.z = v.z; eye.y = v.y + v.def.aimY;
        budget--;
        if (this.free(x, y, z, structure)) return true;
      }
    }
    const list = sim.steelfront?.list;
    if (list) {
      const r2s = cfg.sight.structure * cfg.sight.structure;
      for (let i = 0; i < list.length && budget > 0; i++) {
        const s = list[i];
        if (s.team !== team || !s.alive) continue;
        const dx = x - s.x, dz = z - s.z, d2 = dx * dx + dz * dz;
        if (d2 > r2s) continue;
        if (d2 <= close2) return true;
        // the eye: over the roof, past the box corner toward the point (a ray from the centre would hit its own box)
        const d = Math.sqrt(d2);
        const r = Math.sqrt(s.hw * s.hw + s.hd * s.hd) + cfg.eyeEdge;
        eye.x = d > EPS ? s.x + (dx / d) * r : s.x;
        eye.z = d > EPS ? s.z + (dz / d) * r : s.z;
        eye.y = s.type.h + cfg.eyeHeight;
        budget--;
        if (this.free(x, y, z, structure)) return true;
      }
    }
    return false;
  }

  /** One ray eye -> point against the static world; true = nothing in between (or only the target structure's box) */
  free(x, y, z, structure) {
    this.rays++;
    if (!castSegment(this.sim, eye.x, eye.y, eye.z, x, y, z, TEAM.NONE, hit)) return true;
    if (structure >= 0 && hit.surface === SURFACE.OBSTACLE) {
      const o = this.sim.world.arena.obstacles[hit.index];
      if (o && o.sf === structure) return true;
    }
    return false;
  }
}
