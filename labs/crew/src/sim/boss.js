// STEEL MEN: Crew - campaign boss phases (block C101): a mech group with `phases` changes when its units' HP drops - its
// shield (the share of every hit it absorbs) and its behaviour (rage: MechBrain never takes cover / retreats and closes to
// rules.bossRageRangeShare of its preferred range). Reinforcements, radio and the like hang on the trigger
// bossPhase { group, phase, unit? } of the script (campaignPlan.js / campaign.js). Generic: the code knows no boss.
//
// Script (a mech group, usually boss: true):
//   "phases": [ { "hp": 0.66, "shield": 0.6 }, { "hp": 0.33, "shield": 0.1, "rage": true } ]
//   hp     0..1 (required): once the unit's core share or whole HP share is at / below it, the next phase starts. The fight
//          starts in phase 0; crossing phases[k].hp starts phase k + 1 (a big hit can skip phases: each one starts in order,
//          in the same tick).
//   shield 0..1 (optional): the new shield share (x the bossShield effect for a boss group, / the difficulty's bossHp lever,
//          exactly as the group's own `shield`); missing = keeps the shield it has.
//   rage   (optional): true = rage from this phase on (MechBrain), false = calm again; missing = keeps it.
//   eject  (optional, [C101] V5 Kowacz): true = the pilot ejects when this phase starts - the mech is destroyed by the script
//          (onFootScript scriptDestroy: nobody gets the kill), the pilot never dies; until then its core never drops below
//          this hp (minCoreShare), so no hit kills it before. The group's destroy / boss objective counts it as down.
// Trigger: { "type": "bossPhase", "group": "kolar", "phase": 1, "unit"?: 0 } = that unit (any without unit) reached phase 1.
//
// API (pure simulation: deterministic, no allocation per tick, no three.js / DOM):
//   cleanBossPhases(raw, scaleOf, problems, id)   plan: the group's frozen phase list ([] = none)
//   createBossState(sim) / resetBossState(sim)    sim.campaign.bossPhase (Int8Array per mech: the phase it is in)
//   stepBoss(sim)                                 every campaign tick (after the withdrawals, before the objectives)
//   bossPhaseReached(sim, g, unit, phase)         trigger bossPhase
//   bossStatus(sim, out)                          HUD: the boss of the focused boss objective (hp share, phase, shield)
//   hashBoss(sim, add)                            state hash part
import { OBJ } from './campaignPlan.js';
import { scriptDestroy } from './onFootScript.js';   // [C101] eject

const MAX_PHASES = 8;
const KEEP = -1;   // a phase that does not change the shield / the rage
const SLACK = 1 + 1e-9;   // a threshold met exactly (minCoreShare floors) counts
// [C101 review 5.4] = campaign.js OBJ_STATE.ACTIVE (not imported: campaign.js imports this file; dev/campaign-venus-test checks
// they match)
export const OBJ_ACTIVE = 1;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * A group's phases: [{ hp, damageScale (KEEP = unchanged), shield (the share shown, KEEP = unchanged), rage (1 on, 0 off,
 * KEEP) }] sorted by hp, highest first (frozen). scaleOf(shield) = { damageScale, shield } of the group's own formula
 * (campaignPlan.js: bossShield effect, bossHp lever). Bad entries are reported and left out.
 */
export function cleanBossPhases(raw, scaleOf, problems, id) {
  if (raw === undefined || raw === null) return Object.freeze([]);
  if (!Array.isArray(raw)) { problems.push(`group ${id}: phases is not a list`); return Object.freeze([]); }
  const out = [];
  for (const [i, p] of raw.entries()) {
    if (out.length >= MAX_PHASES) { problems.push(`group ${id}: over ${MAX_PHASES} phases`); break; }
    if (!isObj(p) || !finite(p.hp) || !(p.hp > 0 && p.hp < 1)) { problems.push(`group ${id}: phase ${i} needs hp (0..1)`); continue; }
    if (p.shield !== undefined && !(finite(p.shield) && p.shield >= 0 && p.shield <= 1)) problems.push(`group ${id}: phase ${i} shield must be 0..1`);
    if (p.rage !== undefined && typeof p.rage !== 'boolean') problems.push(`group ${id}: phase ${i} rage must be true / false`);
    if (p.eject !== undefined && typeof p.eject !== 'boolean') problems.push(`group ${id}: phase ${i} eject must be true / false`);
    const s = finite(p.shield) && p.shield >= 0 && p.shield <= 1 ? scaleOf(p.shield) : null;
    out.push(Object.freeze({
      hp: p.hp,
      damageScale: s ? s.damageScale : KEEP,
      shield: s ? s.shield : KEEP,
      rage: typeof p.rage === 'boolean' ? (p.rage ? 1 : 0) : KEEP,
      eject: p.eject === true,   // [C101]
    }));
  }
  out.sort((a, b) => b.hp - a.hp);
  return Object.freeze(out);
}

/** [C101] The core floor of a group with an eject phase: the highest eject threshold (0 = none) */
export function ejectFloor(phases) {
  for (let p = 0; p < phases.length; p++) if (phases[p].eject) return phases[p].hp;   // sorted: highest first
  return 0;
}

/** sim.campaign.bossPhase (createCampaign, after sim.campaign exists) */
export function createBossState(sim) {
  sim.campaign.bossPhase = new Int8Array(sim.mechs.length);
  for (let i = 0; i < sim.mechs.length; i++) sim.mechs[i].bossRage = false;
}

/** Round start: phase 0, the group's own shield, no rage (resetCampaign) */
export function resetBossState(sim) {
  const cs = sim.campaign;
  cs.bossPhase.fill(0);
  const groups = cs.plan.groups;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g.vehicle || !g.phases || g.phases.length === 0) continue;
    for (let k = 0; k < g.count; k++) {
      const m = sim.mechs[g.first + k];
      if (!m) continue;
      m.damageScale = g.damageScale;
      m.bossRage = false;
      const floor = ejectFloor(g.phases);   // [C101] no hit kills it before it ejects
      if (floor > 0) m.minCoreShare = floor;
    }
  }
}

/** Every campaign tick: a spawned unit of a group with phases at / below its next threshold enters the next phase(s) */
export function stepBoss(sim) {
  const cs = sim.campaign;
  const groups = cs.plan.groups;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const ph = g.phases;
    if (g.vehicle || !ph || ph.length === 0 || !cs.spawned[gi]) continue;
    for (let k = 0; k < g.count; k++) {
      const idx = g.first + k;
      const m = sim.mechs[idx];
      if (!m || !m.alive || m.withdrawing === true) continue;
      const core = m.def.corePart;
      const coreShare = m.partHp[core] / m.def.parts[core].hp;
      const hpShare = m.maxHp > 0 ? m.hp / m.maxHp : 1;
      const share = Math.min(coreShare, hpShare);
      let p = cs.bossPhase[idx];
      while (p < ph.length && share <= ph[p].hp * SLACK) {
        const next = ph[p];
        if (next.damageScale !== KEEP) m.damageScale = next.damageScale;
        if (next.rage !== KEEP) m.bossRage = next.rage === 1;
        p++;
        if (next.eject) {   // [C101] the pilot ejects: the script destroys the mech (the floor off first)
          m.minCoreShare = 0;
          m.damageScale = 1;   // [C101 review 4.1] a phase shield of 1 (damageScale 0) would stop the script's kill
          m.bossRage = false;
          scriptDestroy(sim, gi, k);
          break;
        }
      }
      cs.bossPhase[idx] = p;
    }
  }
}

/** Trigger bossPhase: unit `unit` (-1 = any) of group g (spawned) is in phase `phase` or later */
export function bossPhaseReached(sim, g, unit, phase) {
  const cs = sim.campaign;
  if (unit >= 0) return unit < g.count && cs.bossPhase[g.first + unit] >= phase;
  for (let k = 0; k < g.count; k++) if (cs.bossPhase[g.first + k] >= phase) return true;
  return false;
}

/** The shield share a unit shows now: its group's or its current phase's (the last phase that set one) */
function shieldNow(g, phase) {
  for (let p = phase - 1; p >= 0; p--) if (g.phases[p].shield !== KEEP) return g.phases[p].shield;
  return g.shieldShare ?? 0;
}

/**
 * HUD: the boss of the focused (first active, required first) boss objective - the first unit of its groups still in the
 * fight. out = { hp (0..1 of its whole HP), phase (0..), phases (count + 1 = phases of the fight), shield (0..1),
 * rage, character (campaign character id | null), group (group index) }. false = no boss to show.
 */
export function bossStatus(sim, out) {
  const cs = sim.campaign;
  if (!cs) return false;
  const plan = cs.plan;
  let pick = -1;
  for (let i = 0; i < cs.obj.length; i++) {
    if (cs.obj[i] !== OBJ_ACTIVE || plan.objectives[i].type !== OBJ.BOSS) continue;
    if (pick < 0 || (!plan.objectives[i].optional && plan.objectives[pick].optional)) pick = i;
  }
  if (pick < 0) return false;
  const o = plan.objectives[pick];
  for (let n = 0; n < o.groups.length; n++) {
    const gi = o.groups[n];
    if (!cs.spawned[gi]) continue;
    const g = plan.groups[gi];
    if (g.vehicle) continue;
    for (let k = 0; k < g.count; k++) {
      const m = sim.mechs[g.first + k];
      if (!m || !m.alive || m.withdrawing === true || m.offstage) continue;
      const phase = cs.bossPhase[g.first + k];
      out.hp = m.maxHp > 0 ? Math.max(0, Math.min(1, m.hp / m.maxHp)) : 0;
      out.phase = phase;
      out.phases = (g.phases?.length ?? 0) + 1;
      out.shield = g.phases ? shieldNow(g, phase) : (g.shieldShare ?? 0);
      out.rage = m.bossRage === true;
      out.character = g.character;
      out.group = gi;
      return true;
    }
  }
  return false;
}

/** State hash part (nothing new for a mission without phases: every phase 0, still added - campaign only, solo) */
export function hashBoss(sim, add) {
  const cs = sim.campaign;
  for (let i = 0; i < cs.bossPhase.length; i++) if (cs.bossPhase[i] !== 0) { add(i); add(cs.bossPhase[i]); }
}
