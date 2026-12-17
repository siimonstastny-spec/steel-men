// STEEL MEN: Crew - [C147] "the shield covers the damage first" checks of dev/sim-test.js (own module: sim-test.js only
// imports and calls it). Pure simulation (no three.js / DOM); loads the workshop catalog itself (data/rts/stats.json,
// data/loadout.json, data/models.json) for the Mercury Laser Shield arm (ShieldLaser.arm) with the REAL data shares.
//   shieldFirstChecks({ check, log, balance, rules, duel }) - duel = data/arenas/duel.json
// User 2026-12-17 (docs/blocks/C147.md): a hit the shield covers goes whole into the shield while it has capacity, only the
// rest reaches the armour; no share leaks. Checks: the reactor shield (C4) takes a 25 hit whole (QA C144 round 4: 15 + 10
// before), the rest after it is empty goes on; the workshop arm shield has absorb 1; a lowered (C8 side) and a raised
// (C108) arm shield take a covered hit whole, the rest after it breaks goes on; a mech hit from the covered direction loses
// no armour while its shield lasts.

import { ArenaSim } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { resolveMatch } from '../src/sim/match.js';
import { damageMech, armShieldCover } from '../src/sim/damage.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { buildCatalog, getPart, availableTo } from '../src/loadout/catalog.js';
import { makeLoadout } from '../src/loadout/loadout.js';
import { buildBalancePatch, mergeBalancePatch } from '../src/loadout/convert.js';

const LANE_X = -50;          // duel arena: open lane (as sim-test.js / shield-checks.js)
const LANE_Z = 80;
const EPS = 1e-6;
const HIT = 25;              // the QA hit (verify-c141-c144-round4.md: 25 on a 110 reactor shield)
const RANGE = 50;            // m to the source of the test hits
const SHIELD_ARM = 'ShieldLaser.arm';   // Mercury Laser Shield (the user's loadout)
const MAX_HITS = 10000;      // survival loop guard

function place(m, x, z, yaw) {
  m.x = m.prevX = x; m.z = m.prevZ = z;
  m.legYaw = m.prevLegYaw = yaw;
  m.twist = m.prevTwist = 0;
}

const partSum = (p) => p.partHp.reduce((s, v) => s + Math.max(0, v), 0);

export async function shieldFirstChecks({ check, log, balance, rules, duel }) {
  check(balance.shield.absorb === 1 && balance.damage.armShieldRaisedAbsorb === 1,
    'C147: data shares of the shields are 1 (balance shield.absorb, damage.armShieldRaisedAbsorb)',
    `shield.absorb ${balance.shield.absorb}, armShieldRaisedAbsorb ${balance.damage.armShieldRaisedAbsorb}`);
  let b, faction;
  try {
    const fetchRoot = async (p) => (await fetch(new URL(p, LOADOUT_ROOT_URL))).json();
    const [stats, loadoutData, models] = await Promise.all([
      fetchRoot(LOADOUT_DATA.stats), fetchRoot(LOADOUT_DATA.loadout), fetchRoot(LOADOUT_DATA.models)]);
    const catalog = buildCatalog({ stats, loadout: loadoutData, balance, models });
    const part = getPart(catalog, SHIELD_ARM);
    faction = part ? catalog.factionIds.find((f) => availableTo(part, f)) : null;
    if (!faction) { check(false, `C147: ${SHIELD_ARM} in the workshop catalog`); return; }
    const lo = makeLoadout(faction, 'Basic.legs', 'Basic.torso', SHIELD_ARM, 'Basic.arm');
    const plain = makeLoadout(faction, 'Basic.legs', 'Basic.torso', 'Basic.arm', 'Basic.arm');
    const { patch } = buildBalancePatch(catalog, [{ id: 'c147a', loadout: lo }, { id: 'c147b', loadout: plain }]);
    b = mergeBalancePatch(balance, patch);
  } catch (err) {
    check(false, 'C147: workshop Laser Shield mech (catalog load / build)', String(err?.message ?? err));
    return;
  }
  const sim = (player) => new ArenaSim({ balance: b, arena: duel, rules, seed: 11,
    match: resolveMatch(b, 'duel', { playerMech: player, enemyMechs: ['c147b'], enemies: 1 }) });
  const cmd = createCommand();
  const reset = () => {
    cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.sprint = false; cmd.fireLeft = false; cmd.fireRight = false;
    cmd.shieldBash = false; cmd.aimYaw = 0; cmd.aimPitch = 0;
  };
  /** A fresh sim, the player at the lane facing -Z, raised = holding the shield arm's trigger for 1 s */
  const setup = (player, raised) => {
    const s = sim(player);
    const p = s.player;
    place(p, LANE_X, LANE_Z, 0);
    reset();
    cmd.fireLeft = raised;
    for (let i = 0; i < s.hz; i++) s.step(cmd);
    p.protect = 0; p.partShield = 0;   // only the shield under test (C83 part shields always took hits whole)
    return { s, p };
  };
  const hitFrom = (s, p, sx, sz, amount = HIT) => {
    const pi = p.def.corePart;
    damageMech(s, p, pi, amount, 1, sx, sz, p.x, p.def.parts[pi].cy, p.z);
  };

  // --- the reactor shield (C4): a covered hit whole, the rest after it is empty goes on
  {
    const { s, p } = setup('c147b', false);
    p.shield = 110;
    const hp0 = partSum(p);
    hitFrom(s, p, p.x, p.z - RANGE);
    const whole = hp0 - partSum(p) < EPS && Math.abs(p.shield - (110 - HIT)) < EPS;
    p.shield = 10;
    const hp1 = partSum(p);
    hitFrom(s, p, p.x, p.z - RANGE);
    const rest = hp1 - partSum(p);
    // the rest exactly HIT - 10 (a guard ability of the parts may cut it further: C83, after the shields)
    const want = p.def.abilities.guard.length > 0 ? rest > 0 && rest <= HIT - 10 + EPS : Math.abs(rest - (HIT - 10)) < EPS;
    check(whole && p.shield === 0 && want,
      'C147: reactor shield takes a 25 hit whole (no armour), an emptying hit passes only the rest',
      `armour ${(hp0 - partSum(p) - rest).toFixed(2)} at full shield, rest ${rest.toFixed(2)} (want ${HIT - 10})`);
  }

  // --- the workshop arm shield (Laser Shield): absorb 1, lowered side cover and raised cover take the hit whole
  {
    const { s, p } = setup('c147a', false);
    const mt = p.def.mounts[0];
    check(p.def.hasArmShield && mt.shieldHp > 0 && mt.shieldAbsorb === 1,
      'C147: the workshop Laser Shield arm takes absorb 1 (data/loadout.json armShield)', `${faction}: absorb ${mt.shieldAbsorb}, HP ${mt.shieldHp}`);
    // lowered (C8): a direction its side cone covers
    let side = null;
    for (let a = 0; a < 360 && !side; a += 5) {
      const r = (a * Math.PI) / 180;
      const sx = p.x + Math.sin(r) * RANGE, sz = p.z + Math.cos(r) * RANGE;
      if (armShieldCover(s, p, p.def.corePart, sx, sz) === 0) side = { sx, sz };
    }
    p.shield = 0;
    const hp0 = partSum(p), sh0 = p.armShieldHp[0];
    if (side) hitFrom(s, p, side.sx, side.sz);
    check(!!side && hp0 - partSum(p) < EPS && Math.abs(sh0 - p.armShieldHp[0] - HIT) < EPS,
      'C147: lowered arm shield (C8 side cover) takes a covered hit whole, nothing into the armour',
      `armour ${(hp0 - partSum(p)).toFixed(2)}, shield ${(sh0 - p.armShieldHp[0]).toFixed(2)} (want ${HIT})`);
  }
  {
    const { s, p } = setup('c147a', true);
    p.shield = 0;
    const hp0 = partSum(p), sh0 = p.armShieldHp[0];
    hitFrom(s, p, p.x, p.z - RANGE);
    const whole = p.shieldRaise >= s.world.damage.raisedCoverFrom && hp0 - partSum(p) < EPS
      && Math.abs(sh0 - p.armShieldHp[0] - HIT) < EPS;
    // overflow: 10 left, a 25 hit empties it and only the rest reaches the core (a guard ability may cut the rest further)
    p.armShieldHp[0] = 10;
    const hp1 = partSum(p);
    hitFrom(s, p, p.x, p.z - RANGE);
    const rest = hp1 - partSum(p);
    check(whole && p.armShieldHp[0] === 0 && rest > 0 && rest <= HIT - 10 + EPS,
      'C147: raised arm shield takes a frontal hit whole; once empty only the rest goes on',
      `raise ${p.shieldRaise.toFixed(2)}, armour at full shield ${(hp0 - hp1).toFixed(2)}, rest ${rest.toFixed(2)} (max ${HIT - 10})`);
  }

  // --- [C147 round 2] order: a covered hit goes into the ARM shield first (user: 'nejdřív štít paže'), the reactor keeps its
  // points; a hit from behind (not covered) goes into the reactor
  {
    const { s, p } = setup('c147a', true);
    p.shield = 110;
    const hp0 = partSum(p), sh0 = p.armShieldHp[0];
    hitFrom(s, p, p.x, p.z - RANGE);
    const front = { arm: sh0 - p.armShieldHp[0], reactor: 110 - p.shield, armour: hp0 - partSum(p) };
    hitFrom(s, p, p.x, p.z + RANGE);   // from behind
    const back = { reactor: 110 - front.reactor - p.shield, arm: sh0 - front.arm - p.armShieldHp[0] };
    check(Math.abs(front.arm - HIT) < EPS && front.reactor === 0 && front.armour < EPS && Math.abs(back.reactor - HIT) < EPS
      && Math.abs(back.arm) < EPS && p.lastHitBy === 1,
    'C147 r2: a covered hit goes into the arm shield first (reactor untouched), an uncovered one into the reactor; the hit counts (lastHitBy)',
    `front: arm ${front.arm.toFixed(2)}, reactor ${front.reactor.toFixed(2)}; behind: reactor ${back.reactor.toFixed(2)}, arm ${back.arm.toFixed(2)}`);
  }

  // --- survival: hits from the covered direction take no armour while the shield lasts (reactor + raised arm shield)
  {
    const { s, p } = setup('c147a', true);
    const hp0 = partSum(p);
    let n = 0, leak = 0;
    while (n < MAX_HITS && p.alive && (p.shield > 0 || p.armShieldHp[0] > 0)) {
      const before = partSum(p);
      const shieldsLeft = p.shield + p.armShieldHp[0];
      hitFrom(s, p, p.x, p.z - RANGE);
      if (shieldsLeft >= HIT - EPS) leak += before - partSum(p);   // a hit the shields could still hold whole
      n++;
    }
    check(p.alive && leak < EPS && n > 0,
      'C147: a mech hit from its raised shield\'s side loses no armour until the shields are empty (no dying with a full shield)',
      `${n} hits, armour lost while the shields held ${leak.toFixed(2)}, total ${(hp0 - partSum(p)).toFixed(2)}`);
  }
  log?.(`C147 shield-first: ${faction} ${SHIELD_ARM}`);
}
