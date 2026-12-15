// Steel Men – [V2R-W2b] shield cover of a V2 robot between swings (docs/notes/v2r-w2b.md, docs/notes/shield-anim.md).
// DISPLAY ONLY. A robot whose arm holds a shield (stats.json arm ability type in MECH_V2.shield.abilities) raises it in a
// fight while no weapon is about to attack: ShieldRaise_<side> → ShieldHold_<side> (loop) → ShieldLower_<side> before the
// next attack, when the fight ends (walking away, no attack order) and on death.
//
// [AN1-F7] The clips are MechRig clips played by the mech's MechAnimatorV2 (setShield: shield<…>Raise → Hold → Lower,
// arm side by slot, Mars plate family by faction); this object only decides when, in the simulation step tick(dt), from
// the mech's state (order, attackLock, weapon cooldowns, destroyed) – read only, deterministic, no allocation.
import { MECH_V2, ANIM_V2 } from '../../config.js';

const P = MECH_V2.shield;
const OFF = 0;
const HOLD = 2;
const ARM_SLOTS = ['leftArm', 'rightArm'];
const WEAPON_SLOTS = ['leftArm', 'rightArm', 'torso', 'legs'];

/** Slot of the mech's shield arm ('leftArm' | 'rightArm') or null – by the arm's ability types, not by its name */
export function shieldSlotOf(mech) {
  for (let i = 0; i < ARM_SLOTS.length; i++) {
    const abilities = mech.parts[ARM_SLOTS[i]]?.stats?.abilities;
    if (!abilities) continue;
    for (let k = 0; k < abilities.length; k++) if (P.abilities.includes(abilities[k].type)) return ARM_SLOTS[i];
  }
  return null;
}

/** Shield controller of a V2 visual, or null (no shield arm, no animation library, clips missing) */
export function createMechV2Shield(visual) {
  const mech = visual.mech;
  // [AN1-F7] the MechRig animator plays shield<…>Raise/Hold/Lower itself, this object only decides when. The old
  // RobotSkeleton clip sampling (stand-in nodes) is gone: no rig = no shield cover.
  const anim = ANIM_V2.enabled ? (mech.animator?.inner ?? mech.animator) : null;
  if (!P.enabled || !anim?.rig) return null;
  const slot = shieldSlotOf(mech);
  return slot && visual.slots[slot] ? new MechV2Shield(visual, slot, anim) : null;
}

export class MechV2Shield {
  constructor(visual, slot, animV2) {
    this.visual = visual;
    this.slot = slot;     // slot of the shield arm
    this.mech = visual.mech;
    this.force = null;    // console / test: true = cover wanted whatever the fight, false = never, null = from the mech
    this.animV2 = animV2; // MechAnimatorV2 that plays the clips
    this.state = OFF;
    this.clipPrefix = visual.mech.parts[slot]?.stats?.rig?.shieldClips
      ?? ANIM_V2.clips.shieldOfFaction[visual.slots[slot]?.asset?.faction] ?? ANIM_V2.clips.shieldPrefix;
  }

  /** The mech wants the cover now (fight, no attack running or about to start, alive) – reads the mech only */
  #wanted() {
    const m = this.mech;
    if (this.force !== null) return this.force === true && !m.destroyed;
    if (m.destroyed || !m.active || m.bay || m.inFlight || m.attackLock > 0) return false;
    const o = m.order;
    if (o?.type !== 'attack') return false;
    const t = o.target;
    if (!t || t.destroyed || t.dead || t.removed) return false;
    // [V2R-W5] The shield arm's own weapon (shield bash) idles at cooldown 0 while no target is in its reach, which kept
    // the cover down for good: it counts only while it runs a cooldown, or when it is the mech's only weapon.
    let next = Infinity;       // s until the soonest other weapon is ready again
    let nextShield = Infinity; // the same for the weapons of the shield arm
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const slot = WEAPON_SLOTS[i];
      const part = m.parts[slot];
      if (!part?.alive) continue;
      const ws = part.weapons;
      if (slot === this.slot) {
        for (let k = 0; k < ws.length; k++) if (ws[k].cooldown < nextShield) nextShield = ws[k].cooldown;
      } else {
        for (let k = 0; k < ws.length; k++) if (ws[k].cooldown < next) next = ws[k].cooldown;
      }
    }
    if (next === Infinity) next = nextShield;                // the shield bash is all the mech has
    else if (nextShield > 0 && nextShield < next) next = nextShield;
    return next > P.lowerLead;
  }

  /** Simulation step dt (s): tells the animator up / down (it plays Raise → Hold → Lower and fades itself) */
  tick(dt) {
    if (!(dt > 0)) return;
    const want = this.#wanted();
    this.state = want ? HOLD : OFF;
    this.animV2.setShield(this.slot, want, this.clipPrefix);
  }

  /** Render side hook kept for MechV2Visual: the pose comes from the rig itself, nothing to override */
  apply() {}

  /** Console / test: 'off' | 'hold' (wanted) */
  get status() { return { state: this.state === OFF ? 'off' : 'hold' }; }

  dispose() {}
}
