// Steel Men – [K3b-W2] ESCORT (DESIGN 3.1 `arrived`, 3.2 `convoy`, 6 mode `convoy`): a slow column of tagged units along a
// route; it halts while a hostile unit / structure (Alliances.areHostile) is within `stopAt` of any member and moves on
// once the area has been clear for SCENARIO.convoy.resumeTicks. At the end of the route the members stand on their slots.
//   action    { type: 'convoy', tag, path: [ref | {x, z}…], speed?, stopAt?, spacing?, side?, haltFlag?, doneFlag? }
//   condition { type: 'arrived', tag, zone: 'm:…', atLeast? }   (default: every live unit of the tag stands in the zone)
//   script    'k3b:convoy' – the controller, one per scenario, started by the first `convoy` action through sc.startScript:
//             its state is part of the scenario hash; a save (= replay) rebuilds it by itself.
// speed = multiplier of the slowest member's moveSpeed (common column speed). Column order = eid order (lowest eid leads).
// Tagged units are picked up at every check, so units spawned later (`spawn` in the same trigger) join the column.
// Determinism: world.tick only, members in eid order, threat scan every SCENARIO.convoy.checkTicks ticks with an early exit
// (the answer – threat or none – does not depend on the scan order). Allocation only when an order is issued (moveTo clones
// the point) or the membership changes – never per tick.
// Units are driven through their own order methods like Forces (moveTo, guard; order.maxSpeed is read by
// Movement.followPath), never through commandBus (this runs inside the tick). While moving, a foreign order (player, AI,
// Forces) is taken back at once; while halted the members are free (armed ones guard their spot) and the resume re-orders
// them. unit.scnDriven = 'convoy' marks members – Forces / AiPlayer should skip such units (request for K3a, see
// docs/notes/k3b-w2.md); until then a convoy belongs to a human side or to a 'script' side with ai.mode 'convoy' / 'script'.
import * as THREE from 'three';
import { SCENARIO } from '../../../config.js';
import { registerCondition, registerAction } from '../registry.js';
import { registerScript } from '../scripts/index.js';
import { isLive } from '../Zones.js';
import { areHostile } from '../../Alliances.js';
import { isTargetable } from '../../Combat.js';
import { clearQueue } from '../../../units/OrderQueue.js';

// SCENARIO.convoy (config.js); the fallbacks only guard a missing section
const DEF_SPEED = SCENARIO.convoy?.speed ?? 0.6;           // default `speed`: × moveSpeed of the slowest member
const DEF_STOP_AT = SCENARIO.convoy?.stopAt ?? 90;         // default `stopAt`: threat radius (world units)
const DEF_SPACING = SCENARIO.convoy?.spacing ?? 18;        // default `spacing`: gap between members (world units)
const CHECK_TICKS = Math.max(1, SCENARIO.convoy?.checkTicks ?? 10); // threat scan + membership refresh period (ticks)
const RESUME_TICKS = SCENARIO.convoy?.resumeTicks ?? 60;   // clear this long before the column moves on (ticks)
const ARRIVE = SCENARIO.convoy?.arriveRadius ?? 14;        // a waypoint counts as passed this close (world units)
const CATCHUP_GAP = SCENARIO.convoy?.catchupGap ?? 1.5;    // gap > spacing × this: the member catches up…
const CATCHUP = SCENARIO.convoy?.catchupMul ?? 1.5;        // …at × this of the common speed (own top speed caps it)
const LAG = SCENARIO.convoy?.lagFactor ?? 2.5;             // a gap > spacing × this slows the leader down…
const LEADER_SLOW = SCENARIO.convoy?.leaderSlowMul ?? 0.5; // …to × this of the common speed
const RETRY_TICKS = SCENARIO.convoy?.retryTicks ?? 90;     // order refused / ended short of the target: again after
const MAX_TRIES = SCENARIO.convoy?.maxTries ?? 3;          // after this many orders ending short the waypoint is skipped
const MAX_SPEED_MUL = 4;   // validation only: `speed` is a multiplier, larger values are a data error (world units by mistake)
const NEAR_FACTOR = 2;     // an own order that ended within ARRIVE × this of its target counts as arrived
const ZONE_MARGIN = SCENARIO.convoy?.zoneMargin ?? 10;

const SCRIPT = 'k3b:convoy';
const STATE_MOVE = 1;
const STATE_HALT = 2;
const STATE_DONE = 3;
const DRIVEN = 'convoy'; // unit.scnDriven value of members
const UNIT_LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const SCRATCH = [];      // controller: tagged units (single-threaded, not re-entrant)
const COUNT = [];        // arrived condition
const _p = new THREE.Vector3();
const _slot = { x: 0, z: 0 }; // #endSlot result

/** Distance from (x, z) inside rect r along the unit direction (dx, dz) to the rect edge (≥ 0) */
function exitDist(r, x, z, dx, dz) {
  let t = Infinity;
  if (dx > 0) t = Math.min(t, (r.x1 - x) / dx); else if (dx < 0) t = Math.min(t, (r.x0 - x) / dx);
  if (dz > 0) t = Math.min(t, (r.z1 - z) / dz); else if (dz < 0) t = Math.min(t, (r.z0 - z) / dz);
  return t === Infinity ? 0 : Math.max(0, t);
}

const tagRef = (tag) => (tag.startsWith('tag:') ? tag : `tag:${tag}`);
const canDrive = (u) => typeof u?.moveTo === 'function' && !u.isStructure;
const d2 = (u, x, z) => {
  const dx = u.position.x - x;
  const dz = u.position.z - z;
  return dx * dx + dz * dz;
};
const isPoint = (p) => p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.z);
// path reference forms resolved by sc.points: marker 'm:…', 'start', 'start:<n|sideId>' (or a point object)
const isPathRef = (p) => typeof p === 'string' && ((p.startsWith('m:') && p.length > 2) || p === 'start' || (p.startsWith('start:') && p.length > 6));

function text(mix, s) {
  const v = String(s ?? '');
  for (let i = 0; i < v.length; i++) mix(v.charCodeAt(i));
  mix(v.length);
}

/** Path references → [{ x, z }] (missing points are dropped with a warning) */
function resolvePath(sc, a) {
  const out = [];
  for (const ref of a.path) {
    const p = isPoint(ref) ? ref : sc.points(ref, a.side ?? null)[0];
    if (p) out.push({ x: p.x, z: p.z });
    else sc.warn(`convoy ${a.tag}: path point "${ref}" not found`);
  }
  return out;
}

/** Ends the control of a unit (convoy finished / replaced / unit left the column) */
function release(u) { if (u && u.scnDriven === DRIVEN) u.scnDriven = null; }

class Convoy {
  constructor(sc, a) {
    this.tag = a.tag;
    this.ref = a._ref ?? tagRef(a.tag);
    this.speed = a.speed ?? DEF_SPEED;
    this.stopAt = a.stopAt ?? DEF_STOP_AT;
    this.spacing = a.spacing ?? DEF_SPACING;
    this.haltFlag = a.haltFlag ?? null;
    this.doneFlag = a.doneFlag ?? null;
    this.path = resolvePath(sc, a);
    this.state = this.path.length ? STATE_MOVE : STATE_DONE;
    this.clear = 0;   // ticks without a threat while halted
    this.cap = 0;     // common speed (world units / s); 0 = unknown (no speed control)
    this.maxGap = 0;  // largest gap of a member behind its predecessor (last tick) – leader slow-down
    this.members = []; // { unit, step, order, tx, tz, done, tries, retryAt } in eid order
    // end slots: behind the last point along the last leg (one point: all at the point)
    const n = this.path.length;
    this.dirX = 0;
    this.dirZ = 0;
    if (n > 1) {
      const dx = this.path[n - 1].x - this.path[n - 2].x;
      const dz = this.path[n - 1].z - this.path[n - 2].z;
      const len = Math.hypot(dx, dz);
      if (len > 0) { this.dirX = dx / len; this.dirZ = dz / len; }
    }
    // final marker zone ('m:…' as the last point): the end slots are fitted inside it, shrunk by ZONE_MARGIN
    this.endRect = null;
    const lastRef = a.path?.[a.path.length - 1];
    const r = n && typeof lastRef === 'string' && lastRef.startsWith('m:') ? sc.markerRect(lastRef) : null;
    if (r && Number.isFinite(r.x0)) {
      const mx = Math.min(ZONE_MARGIN, (r.x1 - r.x0) / 2);
      const mz = Math.min(ZONE_MARGIN, (r.z1 - r.z0) / 2);
      this.endRect = { x0: r.x0 + mx, z0: r.z0 + mz, x1: r.x1 - mx, z1: r.z1 - mz };
    }
  }

  releaseAll() { for (let i = 0; i < this.members.length; i++) release(this.members[i].unit); }
}

/** Controller script: every `convoy` action of the mission adds / replaces (same tag) a convoy here */
class ConvoyController {
  constructor() {
    this.convoys = [];
  }

  init(sc, params) {
    if (params?.tag && Array.isArray(params.path)) this.add(sc, params); // `script` action with convoy params (no validation)
  }

  /** New convoy (a convoy with the same tag is replaced: its members continue on the new path from its first point) */
  add(sc, a) {
    const c = new Convoy(sc, a);
    let i = 0;
    while (i < this.convoys.length && this.convoys[i].ref !== c.ref) i++;
    if (i < this.convoys.length) { this.convoys[i].releaseAll(); this.convoys[i] = c; } else this.convoys.push(c);
    if (c.state === STATE_DONE) { sc.warn(`convoy ${c.tag}: empty path`); return; }
    if (c.haltFlag) sc.setFlag(c.haltFlag, false);
    if (c.doneFlag) sc.setFlag(c.doneFlag, false);
    this.#refresh(sc, c);
    this.#drive(sc, c, sc.world.tick);
  }

  update(sc) {
    const tick = sc.world.tick;
    const check = tick % CHECK_TICKS === 0;
    for (let i = 0; i < this.convoys.length; i++) {
      const c = this.convoys[i];
      if (c.state === STATE_DONE) continue;
      if (check) {
        this.#refresh(sc, c);
        this.#checkThreat(sc, c);
      }
      if (c.state === STATE_MOVE) this.#drive(sc, c, tick);
    }
  }

  // ---------- membership ----------

  /** Live tagged units join (eid order), dead ones / ones inside a mech leave; the common speed follows */
  #refresh(sc, c) {
    let changed = false;
    let w = 0;
    let minStep = c.path.length - 1;
    for (let i = 0; i < c.members.length; i++) {
      const m = c.members[i];
      if (isLive(m.unit) && !m.unit.inside) {
        c.members[w++] = m;
        if (m.step < minStep) minStep = m.step;
      } else { release(m.unit); changed = true; }
    }
    if (w === 0) minStep = 0;
    c.members.length = w;
    const list = sc.collectUnits(c.ref, SCRATCH); // live, eid order
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u.inside || !canDrive(u) || this.#has(c, u)) continue;
      this.#insert(c, { unit: u, step: minStep, order: null, tx: 0, tz: 0, done: false, tries: 0, retryAt: 0 });
      u.scnDriven = DRIVEN;
      changed = true;
    }
    SCRATCH.length = 0;
    if (changed) this.#updateCap(c);
  }

  #has(c, u) {
    for (let i = 0; i < c.members.length; i++) if (c.members[i].unit === u) return true;
    return false;
  }

  #insert(c, m) {
    const list = c.members;
    let i = list.length;
    while (i > 0 && (list[i - 1].unit.eid ?? 0) > (m.unit.eid ?? 0)) i--;
    list.splice(i, 0, m);
  }

  #updateCap(c) {
    let min = Infinity;
    for (let i = 0; i < c.members.length; i++) {
      const s = c.members[i].unit.stats?.mobility?.moveSpeed;
      if (Number.isFinite(s) && s > 0 && s < min) min = s;
    }
    c.cap = min === Infinity ? 0 : min * c.speed;
  }

  // ---------- threat ----------

  #checkThreat(sc, c) {
    const threat = c.stopAt > 0 && this.#threat(sc, c);
    if (c.state === STATE_MOVE) {
      if (threat) this.#halt(sc, c);
      return;
    }
    if (threat) { c.clear = 0; return; }
    c.clear += CHECK_TICKS;
    if (c.clear >= RESUME_TICKS) this.#resume(sc, c);
  }

  /** Any live hostile unit / structure within stopAt of a member? One pass over the world lists, bounding box first */
  #threat(sc, c) {
    let x0 = Infinity; let z0 = Infinity; let x1 = -Infinity; let z1 = -Infinity;
    for (let i = 0; i < c.members.length; i++) {
      const u = c.members[i].unit;
      if (!isLive(u) || u.inside) continue;
      const { x, z } = u.position;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    if (x0 === Infinity) return false;
    const r = c.stopAt;
    const r2 = r * r;
    x0 -= r; z0 -= r; x1 += r; z1 += r;
    const world = sc.world;
    for (let l = 0; l < UNIT_LISTS.length; l++) {
      const list = world[UNIT_LISTS[l]];
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        const ox = o.position.x;
        const oz = o.position.z;
        if (ox < x0 || ox > x1 || oz < z0 || oz > z1 || !isLive(o) || !isTargetable(o)) continue;
        for (let k = 0; k < c.members.length; k++) {
          const u = c.members[k].unit;
          if (!isLive(u) || u.inside) continue;
          if (areHostile(u.team, o.team) && d2(u, ox, oz) <= r2) return true;
        }
      }
    }
    return false;
  }

  #halt(sc, c) {
    c.state = STATE_HALT;
    c.clear = 0;
    if (c.haltFlag) sc.setFlag(c.haltFlag, true);
    for (let i = 0; i < c.members.length; i++) {
      const m = c.members[i];
      if (m.done) continue;
      m.order = null;
      const u = m.unit;
      if (!isLive(u) || u.inside) continue;
      clearQueue(u);
      // armed members defend their spot (an order: Forces leaves busy units alone); the others just stop
      const armed = u.isMech ? Boolean(u.crew) : Boolean(u.canAttack);
      if (!(armed && typeof u.guard === 'function' && u.guard(_p.set(u.position.x, u.position.y, u.position.z)))) u.order = null;
    }
  }

  #resume(sc, c) {
    c.state = STATE_MOVE;
    c.clear = 0;
    if (c.haltFlag) sc.setFlag(c.haltFlag, false);
    for (let i = 0; i < c.members.length; i++) {
      const m = c.members[i];
      m.order = null;
      m.retryAt = 0;
      m.tries = 0;
    }
  }

  // ---------- driving ----------

  /** Every tick while moving: waypoint progress, foreign orders taken back, spacing by order.maxSpeed */
  #drive(sc, c, tick) {
    const last = c.path.length - 1;
    const spacing = c.spacing;
    let prev = null;
    let k = 0;          // live index in the column (end slot)
    let maxGap = 0;
    let left = 0;       // live members not done yet
    for (let i = 0; i < c.members.length; i++) {
      const m = c.members[i];
      const u = m.unit;
      if (!isLive(u) || u.inside) continue; // leaves at the next check
      if (m.done) { prev = m; k++; continue; } // stands on its end slot
      left++;
      if (m.order === null || (u.order !== m.order && u.order?.resume !== m.order)) { // an auto attack resuming ours is ours
        if (m.order !== null && u.order == null) this.#ended(c, m, last, tick); // own order over: arrived or stuck
        else if (m.order !== null) { m.order = null; m.retryAt = 0; }       // foreign order: taken back now
        if (!m.done && m.order === null && tick >= m.retryAt) this.#issue(sc, c, m, k, tick);
      } else if (m.step < last && d2(u, m.tx, m.tz) <= ARRIVE * ARRIVE) { // passing an intermediate waypoint
        m.step++;
        m.tries = 0;
        this.#issue(sc, c, m, k, tick);
      }
      if (m.done) { left--; prev = m; k++; continue; }
      const o = m.order;
      if (o !== null && u.order === o && c.cap > 0) {
        let v = c.cap;
        if (prev === null) { if (c.maxGap > spacing * LAG) v *= LEADER_SLOW; } // leader waits for a stretched column
        else if (m.step < last && !prev.done) {
          const pu = prev.unit;
          const gap = Math.sqrt(d2(u, pu.position.x, pu.position.z));
          if (!this.#behind(c, m, prev)) v = 0;      // ahead of its predecessor: let it pass
          else {
            if (gap > maxGap) maxGap = gap;
            if (gap < spacing) v = 0;                // too close: wait
            else if (gap > spacing * CATCHUP_GAP) v *= CATCHUP;
          }
        }
        o.maxSpeed = v;
        if (v === 0) o.best = undefined; // waiting is no lack of progress (Movement.blockedOnTheWay would give up)
      }
      prev = m;
      k++;
    }
    c.maxGap = maxGap;
    if (left === 0 && k > 0) { // every live member stands on its end slot
      c.state = STATE_DONE;
      c.releaseAll();
      if (c.doneFlag) sc.setFlag(c.doneFlag, true);
    }
  }

  /** Our order of `m` ended (unit.order null): next waypoint when near the target, else a retry (skip after MAX_TRIES) */
  #ended(c, m, last, tick) {
    m.order = null;
    const nearR = ARRIVE * NEAR_FACTOR;
    let near = d2(m.unit, m.tx, m.tz) <= nearR * nearR;
    // final zone: "near" means standing inside it (the slot is inside, so a member that stopped short tries again)
    const r = c.endRect;
    if (near && m.step === last && r) {
      const { x, z } = m.unit.position;
      near = x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
    }
    if (!near && ++m.tries <= MAX_TRIES) { m.retryAt = tick + RETRY_TICKS; return; }
    m.tries = 0;
    m.retryAt = 0;
    if (m.step < last) m.step++;
    else m.done = true;
  }

  /** Is `m` behind its predecessor `p` on the route (earlier waypoint, or further from the same one)? */
  #behind(c, m, p) {
    if (m.step !== p.step) return m.step < p.step;
    const w = c.path[m.step];
    return d2(m.unit, w.x, w.z) >= d2(p.unit, w.x, w.z);
  }

  /**
   * Move order to the member's waypoint (last point: its end slot k × spacing back along the last leg; with a final
   * marker zone the whole column is shifted forward / squeezed so every slot lies inside the zone, see #endSlot)
   */
  #issue(sc, c, m, k, tick) {
    const u = m.unit;
    const p = c.path[m.step];
    let x = p.x;
    let z = p.z;
    if (m.step === c.path.length - 1) {
      if (c.endRect) { this.#endSlot(c, p, k); x = _slot.x; z = _slot.z; } else { x -= c.dirX * c.spacing * k; z -= c.dirZ * c.spacing * k; }
    }
    m.tx = x;
    m.tz = z;
    clearQueue(u);
    const ok = u.moveTo(_p.set(x, sc.world.heightAt?.(x, z) ?? 0, z));
    m.order = ok && u.order ? u.order : null;
    if (m.order === null) { m.retryAt = tick + RETRY_TICKS; return; } // refused (crew still boarding…): no try counted
    if (c.cap > 0) m.order.maxSpeed = c.cap;
  }

  /**
   * End slot k inside c.endRect → _slot. The column (live members, spacing apart, back along the last leg from the point)
   * is shifted forward along the leg when its tail would leave the zone, and squeezed when even that is not enough;
   * the slot is finally clamped into the zone. Same live count → same slots on every member (deterministic, no allocation).
   */
  #endSlot(c, p, k) {
    const r = c.endRect;
    let bx = Math.min(r.x1, Math.max(r.x0, p.x));
    let bz = Math.min(r.z1, Math.max(r.z0, p.z));
    const dx = c.dirX;
    const dz = c.dirZ;
    let sp = c.spacing;
    if (dx !== 0 || dz !== 0) {
      let n = 0;
      for (let i = 0; i < c.members.length; i++) { const u = c.members[i].unit; if (isLive(u) && !u.inside) n++; }
      const len = sp * Math.max(0, n - 1);
      let back = exitDist(r, bx, bz, -dx, -dz);
      if (len > back) {
        const shift = Math.min(len - back, exitDist(r, bx, bz, dx, dz));
        bx += dx * shift;
        bz += dz * shift;
        back += shift;
        if (len > back && n > 1) sp = back / (n - 1);
      }
    }
    const x = bx - dx * sp * k;
    const z = bz - dz * sp * k;
    _slot.x = Math.min(r.x1, Math.max(r.x0, x));
    _slot.z = Math.min(r.z1, Math.max(r.z0, z));
  }

  // ---------- hash / dispose ----------

  hash(mix) {
    mix(this.convoys.length);
    for (let i = 0; i < this.convoys.length; i++) {
      const c = this.convoys[i];
      text(mix, c.tag);
      mix(c.state);
      mix(c.clear);
      mix(c.path.length);
      mix(Math.round(c.cap * 1000));
      mix(Math.round(c.maxGap * 1000));
      mix(c.members.length);
      for (let j = 0; j < c.members.length; j++) {
        const m = c.members[j];
        mix(m.unit.eid ?? -1);
        mix(m.step);
        mix(m.done ? 1 : 0);
        mix(m.tries);
        mix(m.retryAt);
        mix(m.order ? 1 : 0);
      }
    }
  }

  dispose() {
    for (let i = 0; i < this.convoys.length; i++) this.convoys[i].releaseAll();
    this.convoys.length = 0;
  }
}

registerScript(SCRIPT, ConvoyController);

/** The controller of this scenario, started on first use */
function controllerOf(sc) {
  for (let i = 0; i < sc.scripts.length; i++) if (sc.scripts[i].name === SCRIPT) return sc.scripts[i].inst;
  return sc.startScript(SCRIPT, null);
}

// ---------- action `convoy` ----------

registerAction('convoy', {
  compile(a, ctx, path) {
    if (typeof a.tag !== 'string' || !a.tag) ctx.error(`${path}.tag: missing`);
    else a._ref = tagRef(a.tag);
    if (!Array.isArray(a.path) || !a.path.length) ctx.error(`${path}.path: non-empty array of points expected`);
    else a.path.forEach((p, i) => { if (!isPathRef(p) && !isPoint(p)) ctx.error(`${path}.path[${i}]: 'm:…', 'start', 'start:…' or {x, z} expected`); });
    if (a.speed != null && !(Number.isFinite(a.speed) && a.speed > 0 && a.speed <= MAX_SPEED_MUL)) {
      ctx.error(`${path}.speed: multiplier of the slowest member's speed, 0 < speed ≤ ${MAX_SPEED_MUL} expected`);
    }
    if (a.stopAt != null && !(Number.isFinite(a.stopAt) && a.stopAt >= 0)) ctx.error(`${path}.stopAt: number ≥ 0 expected (0 = never halts)`);
    if (a.spacing != null && !(Number.isFinite(a.spacing) && a.spacing > 0)) ctx.error(`${path}.spacing: number > 0 expected`);
    if (a.side != null) ctx.checkSide(a.side, `${path}.side`);
    if (a.haltFlag != null && (typeof a.haltFlag !== 'string' || !a.haltFlag)) ctx.error(`${path}.haltFlag: flag id expected`);
    if (a.doneFlag != null && (typeof a.doneFlag !== 'string' || !a.doneFlag)) ctx.error(`${path}.doneFlag: flag id expected`);
  },
  run(sc, a) { controllerOf(sc)?.add(sc, a); },
});

// ---------- condition `arrived` ----------

registerCondition('arrived', {
  compile(c, ctx, path) {
    if (typeof c.tag !== 'string' || !c.tag) ctx.error(`${path}.tag: missing`);
    else c._ref = tagRef(c.tag);
    if (typeof c.zone !== 'string' || !c.zone.startsWith('m:')) ctx.error(`${path}.zone: marker reference 'm:…' expected`);
    if (c.atLeast != null && !(Number.isInteger(c.atLeast) && c.atLeast >= 1)) ctx.error(`${path}.atLeast: integer ≥ 1 expected`);
  },
  prepare(sc, c) {
    c._zone = sc.zones.zoneOf(c.zone);
    if (c._zone < 0) sc.warn(`condition arrived: map has no zone ${c.zone}`);
  },
  evaluate(sc, c) {
    if (c._zone === undefined) c._zone = sc.zones.zoneOf(c.zone); // not prepared (nested list): once
    if (c._zone < 0) return false;
    sc.collectUnits(c._ref ?? tagRef(c.tag), COUNT);
    let n = 0;
    let k = 0;
    for (let i = 0; i < COUNT.length; i++) {
      const u = COUNT[i];
      if (u.inside) continue; // a crew inside a mech: the mech counts (when tagged)
      n++;
      if (sc.zones.contains(c._zone, u.position.x, u.position.z)) k++;
    }
    COUNT.length = 0;
    return c.atLeast != null ? k >= c.atLeast : n > 0 && k === n;
  },
});
