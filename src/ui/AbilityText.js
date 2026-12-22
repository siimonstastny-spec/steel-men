// Steel Men – [NM3-W2] short texts of the NM2 abilities and weapon properties for the unit panels (RobotPanel, CenterPanel).
// Pure functions of the unit / weapon data (live state of harpoon, reactor, deploy …); every text comes from i18n
// (`ability.*`, `weapon.trait.*`). Display only: reads fields, never writes the simulation.
import { t, getLanguage } from '../i18n/i18n.js';
import { pct } from './hudUtil.js';
import { NM3_W2 } from '../units/glb/Nm3W2.js';

const num = (v) => v.toLocaleString(getLanguage(), { maximumFractionDigits: NM3_W2.ui.decimals }); // decimal comma in Czech
const abilityOf = (u, type) => u.stats?.abilities?.find((a) => a.type === type) ?? null;

/**
 * Lines of the abilities of one part slot of a mech (plain text, escape in the caller): torso = harpoon, command aura,
 * reactor; legs = stability, cooling (teleport shares the flight line of RobotPanel). Empty array = none.
 */
export function mechAbilityLines(mech, slot) {
  const out = [];
  if (slot === 'torso') {
    const h = mech.harpoonAbility;
    if (h) {
      const state = mech.harpoon?.target ? t('ability.harpoonHolding')
        : (mech.harpoon?.cooldown ?? 0) > 0 ? t('ability.harpoonCooldown', { value: Math.ceil(mech.harpoon.cooldown) })
          : t('ability.harpoonReady', { range: Math.round(h.range ?? 0) });
      out.push(`${t('ability.harpoon')}: ${state}`);
    }
    const a = mech.commandAura;
    if (a) out.push(t('ability.commandAura', { accuracy: pct(a.accuracy ?? 0), speed: pct(a.attackSpeed ?? 0), radius: Math.round(a.radius ?? 0) }));
    const r = mech.reactorAbility;
    if (r) out.push(t('ability.reactor', { value: pct(mech.reactorHeat ?? 0), max: pct(r.max ?? 0) }));
  } else if (slot === 'legs') {
    if ((mech.stabilityAccuracy ?? 0) > 0) out.push(t('ability.stability', { accuracy: pct(mech.stabilityAccuracy) }));
    const c = abilityOf(mech, 'cooling');
    if (c) out.push(t('ability.cooling', { cooldown: pct(1 - (c.cooldownFactor ?? 1)), shield: pct((c.shieldRegenFactor ?? 1) - 1) }));
  }
  return out;
}

/** Lines of the NM2 abilities of a vehicle: unfolding, repair aura, area shield, command aura, reactor (plain text) */
export function vehicleAbilityLines(v) {
  const out = [];
  if (v.stats?.deploy) out.push(t(v.deployT >= 1 ? 'ability.deployed' : v.deployT > 0 ? 'ability.deploying' : 'ability.packed'));
  const a = v.repairAura;
  if (a) {
    out.push(t(v.repairAuraTargets > 0 ? 'ability.repairAuraActive' : 'ability.repairAura',
      { hp: num(a.hpPerSecond ?? 0), count: a.maxTargets ?? 0, targets: v.repairAuraTargets, range: Math.round(a.range ?? 0) }));
  }
  if (v.commandAura) out.push(t('ability.commandAura', { accuracy: pct(v.commandAura.accuracy ?? 0), speed: pct(v.commandAura.attackSpeed ?? 0), radius: Math.round(v.commandAura.radius ?? 0) }));
  if (v.reactorAbility) out.push(t('ability.reactor', { value: pct(v.reactorHeat ?? 0), max: pct(v.reactorAbility.max ?? 0) }));
  return out;
}

/** Properties of a weapon (stats.json weapon): armour piercing, rust, several targets, ramp-up, shield drain (plain text lines) */
export function weaponTraits(s) {
  const out = [];
  if (!s) return out;
  if (s.armorPierce > 0) out.push(t('weapon.trait.armorPierce', { value: pct(s.armorPierce) }));
  const effects = s.effects;
  if (effects) {
    for (let i = 0; i < effects.length; i++) {
      const e = effects[i];
      if (e.type === 'armorShred') out.push(t('weapon.trait.armorShred', { amount: num(e.amount ?? 0), max: num(e.max ?? 0), seconds: num(e.duration ?? 0) }));
      else if (e.type === 'shieldDrain') out.push(t('weapon.trait.shieldDrain', { amount: Math.round(e.amount ?? 0) }));
    }
  }
  if (s.multiTarget) out.push(t('weapon.trait.multiTarget', { count: s.multiTarget.count ?? 1 }));
  if (s.ramp) out.push(t('weapon.trait.ramp', { max: num(s.ramp.max ?? 1) }));
  return out;
}
