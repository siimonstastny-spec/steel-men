// STEEL MEN: Crew - [C108] raised arm shield checks of dev/sim-test.js (own module: sim-test.js only imports and calls it).
// Pure simulation (no three.js / DOM); loads the workshop catalog itself (data/rts/stats.json, data/loadout.json,
// data/models.json) for the three RTS shield arms.
//   shieldChecks({ check, log, balance, rules, duel }) - duel = data/arenas/duel.json
// What it checks (docs/blocks/C108.md, "Testy"): the trigger of a raisable shield arm raises it (raise / lower time), the
// raised shield covers the torso front in the wider cone (core and both arms; projectile, mech melee, monster), not from
// behind; a lowered one = the C8 rule unchanged; walk x raisedMoveFactor; the shield arm neither fires nor bashes while
// raised, the other arm fires; a mech without a shield arm unchanged; Shield / ShieldEnergy / ShieldLaser are all
// raisable (bash only the physical Shield); the trigger never bashes, cmd.shieldBash only with a lowered physical shield;
// no default key / pad button for shieldBash; a wreck raises nothing; determinism (commands and bots).

import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand, shieldMountOf } from '../src/sim/mech.js';
import { resolveMatch } from '../src/sim/match.js';
import { damageMech, damageMechByMonster, MONSTER_HIT, shieldRaisedAt, raisedShieldCover } from '../src/sim/damage.js';
import { EV } from '../src/sim/events.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { KEYBINDINGS } from '../src/config/keys.js';
import { ARENA_INPUT } from '../src/config/arena.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { buildCatalog, getPart, availableTo } from '../src/loadout/catalog.js';
import { makeLoadout, summarize } from '../src/loadout/loadout.js';
import { buildBalancePatch, mergeBalancePatch } from '../src/loadout/convert.js';

const LANE_X = -50;          // duel arena: open lane x = -50 from z = 90 to z = -10 (as sim-test.js)
const LANE_Z = 80;
const EPS = 1e-6;
const SHIELD_HP = 400;       // test shield (big enough that nothing breaks it)
const SHIELD_ABSORB = 0.5;   // test shield's own absorb (below balance armShieldRaisedAbsorb)
const HIT = 40;              // damage of the geometric test hits
const DET_TICKS = 30 * 60;   // bot determinism: 60 s
const HASH_EVERY = 30;

/** Puts a mech at (x, z) facing yaw (legs and torso) */
function place(m, x, z, yaw) {
  m.x = m.prevX = x; m.z = m.prevZ = z;
  m.legYaw = m.prevLegYaw = yaw;
  m.twist = m.prevTwist = 0;
}

/** A duel on the balance with extra mech entries; brains = AI enemies (and the player when auto) */
function duelSim(balance0, rules, duel, extra, player, enemy, seed, brains = false, auto = false) {
  const balance = { ...balance0, mechs: { ...balance0.mechs, ...extra } };
  return new ArenaSim({ balance, arena: duel, rules, seed, createBrain: brains ? createBrain : null, autoPlayer: auto,
    match: resolveMatch(balance, 'duel', { playerMech: player, enemyMechs: [enemy], enemies: 1 }) });
}

/** Counts events of a type for mech index b (field `b`) and optionally arm / mount index a during the last step */
function countEv(s, type, b, a = -1) {
  let n = 0;
  for (let k = 0; k < s.events.count; k++) {
    const e = s.events.list[k];
    if (e.type === type && e.b === b && (a < 0 || e.a === a)) n++;
  }
  return n;
}

export async function shieldChecks({ check, log, balance, rules, duel }) {
  const std = balance.mechs.standard;
  const D = balance.damage;
  const shield = (bash) => ({ hp: SHIELD_HP, absorb: SHIELD_ABSORB, raise: true, bash });
  // shR: left = raisable shield (+ fist for the bash), right = autocannon; shP: the same, passive C8 shield (no raise)
  const extra = {
    shR: { ...std, weapons: ['fist', 'autocannon'], armShields: [shield(true), null] },
    shN: { ...std, weapons: ['fist', 'autocannon'], armShields: [shield(false), null] },   // raisable, no bash
    shP: { ...std, weapons: ['fist', 'autocannon'], armShields: [{ hp: SHIELD_HP, absorb: SHIELD_ABSORB }, null] },
    plain: { ...std, weapons: ['fist', 'autocannon'] },
  };
  const sim = (player, seed = 7, enemy = 'plain') => duelSim(balance, rules, duel, extra, player, enemy, seed);
  const cmd = createCommand();
  const reset = (c, yaw) => {
    c.throttle = 0; c.turn = 0; c.strafe = 0; c.sprint = false; c.fireLeft = false; c.fireRight = false; c.shieldBash = false;
    c.aimYaw = yaw; c.aimPitch = 0;
  };

  // --- data / definition
  const s0 = sim('shR');
  const p0 = s0.player;
  check(p0.def.hasShieldRaise && p0.def.mounts[0].shieldRaise && p0.def.mounts[0].shieldBash && !p0.def.mounts[1].shieldRaise
    && shieldMountOf(p0.def, 'fireLeft') === 0 && shieldMountOf(p0.def, 'fireRight') === -1,
  'C108: armShields[i].raise / .bash -> def.mounts[i].shieldRaise / shieldBash, shieldMountOf by trigger');
  const sp = sim('shP');
  check(!sp.player.def.hasShieldRaise && sp.player.def.hasArmShield && !sp.player.def.mounts[0].shieldRaise,
    'C108: an arm shield without raise (old data, C8 tests) is passive only');

  // --- raise / lower time
  {
    const s = sim('shR');
    const p = s.player;
    place(p, LANE_X, LANE_Z, 0);
    reset(cmd, 0);
    cmd.fireLeft = true;
    const want = Math.ceil(D.armShieldRaiseSeconds * s.hz - EPS);
    let ticks = 0;
    while (p.shieldUp[0] < 1 && ticks < 5 * s.hz) { s.step(cmd); ticks++; }
    const upTicks = ticks;
    cmd.fireLeft = false;
    ticks = 0;
    while (p.shieldUp[0] > 0 && ticks < 5 * s.hz) { s.step(cmd); ticks++; }
    const downWant = Math.ceil(D.armShieldLowerSeconds * s.hz - EPS);
    check(upTicks === want && ticks === downWant && p.shieldRaise === 0 && p.shieldMove === 1,
      'C108: holding the shield arm trigger raises it in armShieldRaiseSeconds, releasing lowers it in armShieldLowerSeconds',
      `up ${upTicks} ticks (want ${want}), down ${ticks} (want ${downWant})`);
  }

  // --- cover geometry: raised vs. passive (the enemy at 50 m straight ahead = the player's front)
  const geo = (player, raise) => {
    const s = sim(player);
    const p = s.player;
    place(p, LANE_X, LANE_Z, 0);   // faces -Z
    reset(cmd, 0);
    cmd.fireLeft = raise;
    for (let i = 0; i < s.hz; i++) s.step(cmd);
    const at = (deg, part, amount = HIT) => {   // source at deg off the torso front (+ = left), 50 m away
      const a = deg * Math.PI / 180;
      const sx = p.x - Math.sin(a) * 50, sz = p.z - Math.cos(a) * 50;
      p.shield = 0; p.partShield = 0;
      const pi = part === 'core' ? p.def.corePart : p.def.parts.findIndex((q) => q.id === part);
      const hp0 = p.partHp[pi], sh0 = p.armShieldHp[0];
      s.events.clear();
      damageMech(s, p, pi, amount, 1, sx, sz, p.x, p.def.parts[pi].cy, p.z);
      return { part: hp0 - p.partHp[pi], shield: sh0 - p.armShieldHp[0] };
    };
    return { s, p, at };
  };
  {
    const R = geo('shR', true), P = geo('shR', false), O = geo('shP', false);
    const right60 = R.at(-60, 'core'), right60p = P.at(-60, 'core');
    const rightArm = R.at(0, 'rightArm'), rightArmP = P.at(0, 'rightArm');
    const behind = R.at(180, 'core');
    const leg = R.at(0, 'leftLeg');
    const front = R.at(0, 'core');
    const old = O.at(10, 'core'), idle = P.at(10, 'core');
    const ab = Math.max(SHIELD_ABSORB, D.armShieldRaisedAbsorb);
    check(R.p.shieldRaise === 1 && Math.abs(right60.shield - HIT * ab) < EPS && right60p.shield === 0
      && Math.abs(rightArm.shield - HIT * ab) < EPS && rightArmP.shield === 0,
    'C108: a raised shield covers the torso front in the wider cone (60 deg to the far side) and the OTHER arm too',
    `far side ${right60.shield.toFixed(1)} (passive ${right60p.shield}), right arm ${rightArm.shield.toFixed(1)} (passive ${rightArmP.shield})`);
    check(behind.shield === 0 && Math.abs(behind.part - HIT) < EPS && leg.shield === 0 && Math.abs(front.part - HIT * (1 - ab)) < EPS,
      'C108: raised - nothing from behind, legs not covered, front takes max(absorb, armShieldRaisedAbsorb)',
      `behind ${behind.part}, leg shield ${leg.shield}, front part ${front.part.toFixed(2)}`);
    check(Math.abs(old.part - idle.part) < EPS && Math.abs(old.shield - idle.shield) < EPS && Math.abs(old.shield - HIT * SHIELD_ABSORB) < EPS,
      'C108: a lowered raisable shield = the passive C8 shield exactly', `${idle.part}/${idle.shield} vs. ${old.part}/${old.shield}`);
    // monster: 60 deg to the far side - raised blocks (RAISED cover), passive does not
    const mon = (g) => {
      const a = -60 * Math.PI / 180, p = g.p;
      return damageMechByMonster(g.s, p, HIT, 0, 0, p.x - Math.sin(a) * 10, p.z - Math.cos(a) * 10, p.x, p.def.aimY, p.z);
    };
    const mr = mon(R), mp = mon(geo('shR', false));
    const ra = R.p;
    check(mr === 0 && mp === MONSTER_HIT.HIT && shieldRaisedAt(R.s, ra, 0)
      && raisedShieldCover(R.s, ra, ra.x, ra.z - 10) === 0 && raisedShieldCover(R.s, ra, ra.x, ra.z + 10) === -1,
    'C108: a monster attack from the raised cone is blocked (raisedShieldCover for C109), passive not; none from behind',
    `raised ${mr}, passive ${mp}`);
  }

  // --- real hits: projectile (enemy autocannon) and mech melee (enemy fist) on a raised shield
  {
    const s = sim('shR', 9, 'plain');
    const p = s.player, e = s.mechs[1];
    // the player turned 40 deg to the left: the enemy straight down the lane comes from 40 deg to its RIGHT (outside the
    // passive cone of the left shield, -30..80 deg, inside the raised one)
    const turn = 40 * Math.PI / 180;
    place(p, LANE_X, LANE_Z, turn);
    place(e, LANE_X, LANE_Z - 40, Math.PI);
    reset(cmd, turn);
    cmd.fireLeft = true;
    const ec = s.commands[1];
    ec.aimYaw = Math.PI;
    let covered = 0;
    for (let i = 0; i < 4 * s.hz; i++) {
      ec.fireRight = i > s.hz / 2;   // autocannon once the shield is up
      s.step(cmd);
      covered += countEv(s, EV.ARM_SHIELD_HIT, 0);
    }
    check(covered > 0, 'C108: enemy autocannon shots from 40 deg to the far side hit the raised shield', `${covered} covered hits`);
    const s2 = sim('shR', 10, 'plain');
    const p2 = s2.player, e2 = s2.mechs[1];
    place(p2, LANE_X, LANE_Z, 0);
    place(e2, LANE_X, LANE_Z - 8, Math.PI);
    reset(cmd, 0);
    cmd.fireLeft = true;
    const c2 = s2.commands[1];
    c2.aimYaw = Math.PI;
    let melee = 0, coveredM = 0;
    for (let i = 0; i < 4 * s2.hz; i++) {
      c2.fireLeft = i > s2.hz / 2 && i % s2.hz < 3;   // a press now and then
      s2.step(cmd);
      melee += countEv(s2, EV.MELEE_HIT, 1);
      coveredM += countEv(s2, EV.ARM_SHIELD_HIT, 0);
    }
    check(melee > 0 && coveredM > 0, 'C108: an enemy fist blow from the front lands on the raised shield', `${melee} blows, ${coveredM} covered`);
  }

  // --- walk slower; the shield arm never fires, the other arm does
  {
    const run = (raise) => {
      const s = sim('shR');
      const p = s.player;
      place(p, LANE_X, LANE_Z, 0);
      reset(cmd, 0);
      cmd.throttle = 1; cmd.fireLeft = raise;
      for (let i = 0; i < 3 * s.hz; i++) s.step(cmd);
      return p.speed;
    };
    const fast = run(false), slow = run(true);
    check(fast > 0 && Math.abs(slow / fast - D.armShieldRaisedMoveFactor) < 1e-6,
      'C108: walk speed x armShieldRaisedMoveFactor with the shield raised', `${fast.toFixed(2)} -> ${slow.toFixed(2)} m/s`);
    const s = sim('shR');
    const p = s.player;
    place(p, LANE_X, LANE_Z, 0);
    reset(cmd, 0);
    cmd.fireLeft = true; cmd.fireRight = true;
    let left = 0, right = 0;
    for (let i = 0; i < 3 * s.hz; i++) { s.step(cmd); left += countEv(s, EV.FIRE, 0, 0); right += countEv(s, EV.FIRE, 0, 1); }
    check(left === 0 && right > 0 && p.shieldRaise === 1, 'C108: the shield arm trigger raises (no fist blow), the other arm fires',
      `left ${left}, right ${right}`);
  }

  // --- shield bash: only cmd.shieldBash, only a lowered physical shield; a raise drops a pending blow; no default binding
  {
    const bash = (player, raiseAt = -1, hold = true) => {
      const s = sim(player);
      const p = s.player;
      place(p, LANE_X, LANE_Z, 0);
      reset(cmd, 0);
      let n = 0;
      for (let i = 0; i < 3 * s.hz; i++) {
        cmd.shieldBash = hold ? i < 3 : false;
        cmd.fireLeft = raiseAt >= 0 && i >= raiseAt;
        s.step(cmd);
        n += countEv(s, EV.FIRE, 0, 0);
      }
      return n;
    };
    const ok = bash('shR'), noBash = bash('shN'), raised = bash('shR', 0), cancel = bash('shR', 2), never = bash('shR', -1, false);
    check(ok === 1 && noBash === 0 && raised === 0 && cancel === 0 && never === 0,
      'C108: shieldBash bashes once with a lowered physical shield; not without bash, not raised, a raise drops the wind-up, never without the command',
      `bash ${ok}, no-bash arm ${noBash}, raised ${raised}, raised during wind-up ${cancel}, no command ${never}`);
    check(Array.isArray(KEYBINDINGS.shieldBash) && KEYBINDINGS.shieldBash.length === 0 && ARENA_INPUT.gamepad.shieldBash === undefined,
      'C108: shieldBash has no default key and no default pad button');
  }

  // --- mech without a shield arm: unchanged; wreck: no raise
  {
    const s = sim('plain');
    const p = s.player;
    place(p, LANE_X, LANE_Z, 0);
    reset(cmd, 0);
    cmd.fireLeft = true;
    let blows = 0;
    for (let i = 0; i < 2 * s.hz; i++) { s.step(cmd); blows += countEv(s, EV.FIRE, 0, 0); }
    check(!p.def.hasShieldRaise && p.shieldRaise === 0 && p.shieldMove === 1 && blows > 0,
      'C108: a mech without a shield arm fires its left arm as before, no raise', `${blows} blows`);
    const w = sim('shR');
    const q = w.player;
    place(q, LANE_X, LANE_Z, 0);
    q.protect = 0; q.shield = 0;
    damageMech(w, q, q.def.corePart, 1e6, 1, q.x, q.z - 50, q.x, q.def.aimY, q.z);
    for (let i = 0; i < w.hz; i++) w.step(cmd);
    check(!q.alive && q.shieldRaise === 0, 'C108: a wreck raises no shield');
  }

  // --- the three RTS shield arms (workshop catalog)
  try {
    const fetchRoot = async (p) => (await fetch(new URL(p, LOADOUT_ROOT_URL))).json();
    const [stats, loadoutData, models] = await Promise.all([
      fetchRoot(LOADOUT_DATA.stats), fetchRoot(LOADOUT_DATA.loadout), fetchRoot(LOADOUT_DATA.models)]);
    const catalog = buildCatalog({ stats, loadout: loadoutData, balance, models });
    const kinds = ['Shield.arm', 'ShieldEnergy.arm', 'ShieldLaser.arm'];
    const rows = [];
    for (const id of kinds) {
      const part = getPart(catalog, id);
      const faction = part ? catalog.factionIds.find((f) => availableTo(part, f)) : null;
      const base = { legs: 'Basic.legs', torso: 'Basic.torso', armR: 'Basic.arm' };
      const lo = makeLoadout(faction, base.legs, base.torso, id, base.armR);
      const sum = part && faction ? summarize(catalog, lo) : null;
      const { patch } = buildBalancePatch(catalog, [{ id: 'c108a', loadout: lo }, { id: 'c108b', loadout: makeLoadout(faction, base.legs, base.torso, 'Basic.arm', 'Basic.arm') }]);
      const b = mergeBalancePatch(balance, patch);
      const s = new ArenaSim({ balance: b, arena: duel, rules, seed: 5,
        match: resolveMatch(b, 'duel', { playerMech: 'c108a', enemyMechs: ['c108b'], enemies: 1 }) });
      const p = s.player;
      place(p, LANE_X, LANE_Z, 0);
      reset(cmd, 0);
      cmd.fireLeft = true;
      let blows = 0;
      for (let i = 0; i < 2 * s.hz; i++) { s.step(cmd); blows += countEv(s, EV.FIRE, 0, 0); }
      rows.push({ id, faction, raise: sum?.armShields?.[0]?.raise === true, bash: sum?.armShields?.[0]?.bash === true,
        up: p.shieldRaise === 1, blows, def: p.def.mounts[0].shieldRaise === true });
    }
    const [sh, en, la] = rows;
    check(rows.every((r) => r.raise && r.def && r.up && r.blows === 0),
      'C108: Shield, ShieldEnergy and ShieldLaser arms are all raised by their trigger (and the trigger never bashes)',
      rows.map((r) => `${r.id} (${r.faction}): raise ${r.raise}, up ${r.up}, blows ${r.blows}`).join('; '));
    check(sh.bash && !en.bash && !la.bash, 'C108: only the physical Shield arm can bash (armShields.bash)');
  } catch (err) {
    check(false, 'C108: workshop shield arms (catalog load / build)', String(err?.message ?? err));
  }

  // --- determinism: the same commands = the same hashes; bots with shield arms (raise and lower again)
  {
    const pattern = () => {
      const s = sim('shR', 21, 'shR');
      const p = s.player;
      place(p, LANE_X, LANE_Z, 0);
      reset(cmd, 0);
      const out = [];
      for (let i = 0; i < 20 * s.hz; i++) {
        cmd.fireLeft = (i % 50) < 30; cmd.throttle = (i % 70) < 35 ? 1 : 0; cmd.shieldBash = (i % 90) === 45;
        s.step(cmd);
        if (i % HASH_EVERY === 0) out.push(s.stateHash() ^ Math.round(p.shieldRaise * 1e6) ^ Math.round(p.x * 1e3));
      }
      return out.join(',');
    };
    check(pattern() === pattern(), 'C108: raising / lowering / bashing is deterministic (same commands = same state)');
    const bots = () => {
      const s = duelSim(balance, rules, duel, extra, 'shR', 'shR', 33, true, true);
      const out = [];
      let raisedTicks = 0, longest = 0, run = 0, lowered = 0;
      for (let i = 0; i < DET_TICKS && s.result === RESULT.NONE; i++) {
        s.step(null);
        const up = s.mechs[1].shieldRaise > 0;
        if (up) { raisedTicks++; run++; longest = Math.max(longest, run); } else { if (run > 0) lowered++; run = 0; }
        if (i % HASH_EVERY === 0) out.push(s.stateHash() ^ Math.round(s.mechs[1].shieldRaise * 1e6));
      }
      return { h: out.join(','), raisedTicks, longest, lowered, hz: s.hz };
    };
    const a = bots(), b2 = bots();
    // longest raise: maxHoldSeconds of the command + the lowering time (ticks)
    const cap = Math.ceil((rules.ai.shield.maxHoldSeconds +D.armShieldLowerSeconds) * a.hz) + 2;
    check(a.h === b2.h, 'C108: AI vs. AI with shield arms is deterministic', `${a.raisedTicks} raised ticks`);
    log(`     C108 bot shield: raised ${a.raisedTicks} ticks of ${DET_TICKS}, lowered ${a.lowered}x, longest ${a.longest} ticks`);
    check(a.raisedTicks === 0 || a.longest <= cap, 'C108: a bot never holds its shield up for good (max hold, then rest)',
      `longest ${a.longest} ticks (cap ${cap})`);
  }
}
