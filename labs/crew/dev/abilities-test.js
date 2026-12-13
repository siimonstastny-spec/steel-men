// STEEL MEN: Crew - checks of block C83 (passive part abilities of the RTS block AB1 in the Crew simulation), headless:
// catalog (abilities in Crew units, shield-bash arm = Crew bash + arm shield, hover legs, damage kind of workshop
// weapons), loadout -> mech entry -> simulation definition, and in the simulation: personal part shield (kinds, lost
// part), area shield (allies in radius only), guard, evasion, deflection (projectiles back at the shooter, not laser
// beams), self-repair after the quiet time, melee bonus, determinism, network extras, forbidden APIs in abilities.js.
// Needs the RTS data of AB1 in data/rts/stats.json (tools/sync-from-rts.ps1): with the old copy the checks marked
// [AB1 data] fail (no guard on Shield, Lightbending = cloak, no hover legs). Open dev/abilities-test.html through the
// local server (port 8090); results print on the page.
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { damageMech, damageMechByMonster, MONSTER_HIT } from '../src/sim/damage.js';
import { createHit } from '../src/sim/raycast.js';
import { EV, SURFACE } from '../src/sim/events.js';
import { WEAPON_KIND } from '../src/sim/world.js';
import { AVOID, AVOID_SRC, DAMAGE_KIND, NO_ABILITIES, SHIELD_LAYER, attackFactor, avoidHit, deflectChance, evasionChance,
  guardFactor } from '../src/sim/abilities.js';
import { ARENA_RULES, NET_QUANT, NET_SESSION } from '../src/config.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { buildCatalog, getPart } from '../src/loadout/catalog.js';
import { makeLoadout, summarize } from '../src/loadout/loadout.js';
import { buildBalancePatch, mergeBalancePatch } from '../src/loadout/convert.js';
import { shieldReadout } from '../src/view/cockpit/hudValues.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const section = (title) => log(`\n<b>${title}</b>`);
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const fetchJson = async (path) => (await fetch(new URL(path, LOADOUT_ROOT_URL))).json();

const LANE_X = -50;   // duel arena: open lane x = -50 from z = 90 to z = -10 (dev/sim-test.js)
const BASE = { legs: 'Basic.legs', torso: 'Basic.torso', armL: 'Basic.arm', armR: 'Basic.arm' };
const SAMPLES = 4000;   // rolls for the evasion / deflect shares

let catalog = null;
let balance = null;
let duelArena = null;

function place(m, x, z, yaw) {
  m.x = m.prevX = x; m.z = m.prevZ = z;
  m.legYaw = m.prevLegYaw = yaw;
  m.twist = m.prevTwist = 0;
}

/** Mech entry id -> loadout (parts over BASE); entries -> merged balance */
function balanceWith(loadouts, extra = {}) {
  const entries = Object.entries(loadouts).map(([id, parts]) => {
    const l = { ...BASE, ...parts };
    return { id, loadout: makeLoadout('earth',l.legs, l.torso, l.armL, l.armR) };
  });
  const { patch, skipped } = buildBalancePatch(catalog, entries);
  if (skipped.length) throw new Error(`loadouts skipped: ${skipped.join(', ')}`);
  const b = mergeBalancePatch(balance, patch);
  return { ...b, mechs: { ...b.mechs, ...extra } };
}

/** A duel without brains (player = ids[0], enemies = the rest), mechs placed in the lane by the caller */
function duel(b, ids, seed = 7, brains = false) {
  const match = resolveMatch(b, 'duel', { playerMech: ids[0], enemyMechs: ids.slice(1), enemies: ids.length - 1 });
  return new ArenaSim({ balance: b, arena: duelArena, match, rules: ARENA_RULES, seed, createBrain: brains ? createBrain : null,
    autoPlayer: brains });
}

/** Events of the current tick buffer of a type */
function eventsOf(sim, type) {
  const list = [];
  for (let i = 0; i < sim.events.count; i++) if (sim.events.list[i].type === type) list.push({ ...sim.events.list[i] });
  return list;
}

const partSum = (m) => m.partHp.reduce((a, v) => a + Math.max(0, v), 0);

/**
 * Damage straight into a part with the reactor shield off (direct call, as from a hit from (sx, sz)); the default source
 * lies 30 m behind the mech (forward = (-sin, -cos) of legYaw), so no C8 arm shield covers it
 */
function hit(sim, m, part, amount, kind = DAMAGE_KIND.PHYSICAL, sx = m.x + Math.sin(m.legYaw) * 30, sz = m.z + Math.cos(m.legYaw) * 30) {
  m.shield = 0;
  return damageMech(sim, m, part, amount, -1, sx, sz, m.x, m.def.parts[part].cy, m.z, kind);
}

// ---------------------------------------------------------------------------------------------------------------- catalog

function catalogChecks() {
  section('Catalog (RTS abilities in Crew units)');
  const L = catalog.config;
  const slot = L.hp.slotScale;
  const ab = (id, type) => getPart(catalog, id)?.abilities?.find((a) => a.type === type) ?? null;
  const ps = ab('PowerShield.legs', 'shield');
  check(ps && near(ps.capacity, 150 * slot.legs * L.abilities.capacityScale, 0.01) && ps.absorbs.includes('physical'),
    'PowerShield legs: personal shield 150 x slotScale (both kinds)', JSON.stringify(ps));
  const es = ab('EnergyShield.arm', 'shield');
  check(es && near(es.capacity, 120 * slot.arm * L.abilities.capacityScale, 0.01) && es.absorbs.length === 1,
    'EnergyShield arm: energy shield 120 x arm slotScale', JSON.stringify(es));
  const ff = ab('ForceField.torso', 'areaShield');
  check(ff && near(ff.capacity, 250 * slot.torso * L.abilities.capacityScale, 0.01) && near(ff.radius, 30 * L.abilities.radiusScale, 0.01),
    'ForceField torso: area shield 250 x torso slotScale, radius 30 x radiusScale', JSON.stringify(ff));
  const sr = ab('SelfRepair.torso', 'regen');
  check(sr && near(sr.hpPerSecond, 4 * slot.torso * L.abilities.repairScale, 0.01) && sr.outOfCombatDelay === 5,
    'SelfRepair torso: regen 4 HP/s x slotScale after 5 s', JSON.stringify(sr));
  const sh = getPart(catalog, 'Shield.arm');
  check(sh && sh.weapon === null && sh.shieldArm?.rtsId === 'shieldBash' && sh.abilities.some((a) => a.type === 'guard'),
    '[AB1 data] Shield arm: the RTS shieldBash becomes the Crew bash (no weapon), guard kept', JSON.stringify(sh?.shieldArm));
  for (const id of ['EnergyShield.arm', 'LaserShield.arm']) {
    const p = getPart(catalog, id);
    check(p && p.weapon === null && p.abilities.some((a) => a.type === 'guard') && p.abilities.some((a) => a.type === 'shield'),
      `[AB1 data] ${id}: no weapon, personal shield + guard`);
  }
  check(ab('LightbendingTorso.torso', 'evasion')?.value === 0.15, '[AB1 data] LightbendingTorso: evasion 0.15');
  check(ab('PhotonDeflector.arm', 'deflect')?.chance === 0.25 && ab('PhotonDeflector.arm', 'deflect')?.beams === false,
    'PhotonDeflector arm: deflect 0.25, not beams');
  check(near(ab('HTHupgrade.legs', 'damageBonus')?.multiplier ?? 0, 1.25), 'HTHupgrade legs: melee x1.25');
  const hv = getPart(catalog, 'PhotonJetLegs.legs')?.hover;
  check(hv && hv.strafeSpeedFactor === 0.85 && hv.reverseSpeedFactor === 0.7 && hv.pivotTurnFactor === 2,
    '[AB1 data] PhotonJetLegs: hover side 0.85, reverse 0.7, pivot 2', JSON.stringify(hv));
  check(getPart(catalog, 'Basic.legs').hover === null && getPart(catalog, 'Basic.arm').abilities.length === 0,
    'Basic parts: no abilities, no hover');
  const kind = (id) => catalog.weapons[getPart(catalog, id)?.weapon?.id]?.damageKind;
  check(kind('LaserRepeater.arm') === 'energy' && kind('PlasmaCannon.arm') === 'energy' && kind('GattlingGun.arm') === 'physical'
    && kind('RocketArm.arm') === 'physical', 'workshop weapons: damage kind = the larger RTS damage part (laser / plasma energy)');
  const rules = catalog.rules;
  check(rules.guardMinFactor === 0.6 && rules.deflectMaxChance === 0.45 && rules.reflectDamageFactor === 1,
    'RTS rules: guardMinFactor 0.6, deflect maxChance 0.45, reflectDamageFactor 1', JSON.stringify(rules));
}

// ---------------------------------------------------------------------------------------------------------------- summary

function summaryChecks() {
  section('Summary and mech entry');
  const lo = (p) => { const l = { ...BASE, ...p }; return makeLoadout('earth',l.legs, l.torso, l.armL, l.armR); };
  const plain = summarize(catalog, lo({}));
  const shielded = summarize(catalog, lo({ legs: 'PowerShield.legs' }));
  check(plain.abilities.length === 0 && plain.partShield === 0 && plain.areaShield === 0, 'Basic loadout: no abilities');
  check(shielded.partShield > 0 && shielded.power > plain.power && shielded.hpTotal >= 0,
    'PowerShield loadout: personal shield in the summary, counted in the power (not in the HP row)',
    `power ${plain.power} -> ${shielded.power}, shield ${shielded.partShield}`);
  const sa = summarize(catalog, lo({ armL: 'Shield.arm', armR: 'EnergyShield.arm' }));
  check(sa.armShields[0] && sa.armShields[1] && sa.weapons[0]?.bash && sa.weapons[1]?.bash,
    '[AB1 data] Shield / EnergyShield arms: C8 arm shields and the bash as before');
  const { patch } = buildBalancePatch(catalog, [{ id: 'a', loadout: lo({ armL: 'Shield.arm' }) }, { id: 'b', loadout: lo({}) },
    { id: 'h', loadout: lo({ legs: 'PhotonJetLegs.legs' }) }]);
  check(Array.isArray(patch.mechs.a.abilities?.list) && patch.mechs.a.abilities.list.some((x) => x.type === 'guard' && x.slot === 'armL')
    && patch.mechs.a.abilities.guardMin === 0.6, '[AB1 data] mech entry: abilities list by slot + RTS rules');
  check(patch.mechs.b.abilities === undefined && patch.mechs.b.pivotTurnFactor === undefined,
    'mech entry without ability parts: no abilities / pivot fields (as before)');
  const h = patch.mechs.h, hs = summarize(catalog, lo({ legs: 'PhotonJetLegs.legs' }));
  check(h.strafeSpeedShare === 0.85 && h.pivotTurnFactor === 2 && near(h.reverseSpeed, hs.reverse, 0.02)
    && hs.reverse >= hs.walk * 0.7 - 0.02,
    '[AB1 data] PhotonJetLegs: strafeSpeedShare 0.85, reverse = walk x 0.7, pivotTurnFactor 2',
    `strafe ${h.strafeSpeedShare}, reverse ${h.reverseSpeed} (walk ${h.walkSpeed}), pivot ${h.pivotTurnFactor}`);
}

// ---------------------------------------------------------------------------------------------------------------- simulation

function definitionChecks() {
  section('Simulation definitions');
  const b = balanceWith({ h: { legs: 'PhotonJetLegs.legs' }, p: {} });
  const s = duel(b, ['h', 'p']);
  const hd = s.mechs[0].def, pd = s.mechs[1].def;
  check(near(hd.strafeSpeed, hd.walkSpeed * 0.85, 1e-9) && hd.pivotTurnFactor === 2 && hd.reverseSpeed > pd.reverseSpeed,
    '[AB1 data] hover def: strafeSpeed = walk x 0.85, pivotTurnFactor 2, faster reverse than Basic legs',
    `strafe ${hd.strafeSpeed.toFixed(2)} / walk ${hd.walkSpeed}, reverse ${hd.reverseSpeed} vs ${pd.reverseSpeed}`);
  check(pd.abilities === NO_ABILITIES && pd.pivotTurnFactor === 1, 'Basic def: NO_ABILITIES, pivotTurnFactor 1 (hash as before)');
  const w = s.world.weapons;
  check(w.laser.damageKind === DAMAGE_KIND.ENERGY && w.autocannon.damageKind === DAMAGE_KIND.PHYSICAL
    && w.fist.damageKind === DAMAGE_KIND.PHYSICAL && w.missiles.damageKind === DAMAGE_KIND.PHYSICAL,
    'balance weapons: laser energy, autocannon / fist / missiles physical (balance.damage.kindByWeaponType)');
  check(s.world.damage.projectileKind[WEAPON_KIND.plasma] === DAMAGE_KIND.ENERGY && s.world.damage.projectileKind[WEAPON_KIND.acid] === DAMAGE_KIND.PHYSICAL
    && s.world.damage.monsterStrikeKind === DAMAGE_KIND.PHYSICAL, 'monster attacks: plasma energy, acid / blows physical');
}

function partShieldChecks() {
  section('Personal part shield');
  const b = balanceWith({ ps: { legs: 'PowerShield.legs', armL: 'EnergyShield.arm' }, es: { armL: 'EnergyShield.arm' } });
  const s = duel(b, ['ps', 'es']);
  const m = s.mechs[0], e = s.mechs[1];
  place(m, LANE_X, 80, 0); place(e, LANE_X, 30, Math.PI);
  const core = m.def.corePart;
  const legCap = getPart(catalog, 'PowerShield.legs').abilities[0].capacity;
  const armCap = getPart(catalog, 'EnergyShield.arm').abilities.find((a) => a.type === 'shield').capacity;
  check(near(m.partShieldMax, legCap + armCap) && near(m.partShield, m.partShieldMax) && near(m.partShieldCap[0], legCap)
    && near(m.partShieldCap[1], legCap + armCap), 'one pool: capacities add up, physical only from the parts absorbing it',
    `max ${m.partShieldMax}, cap ${m.partShieldCap[0]} / ${m.partShieldCap[1]}`);
  const hp0 = partSum(m);
  s.events.clear();
  hit(s, m, core, legCap + 50, DAMAGE_KIND.PHYSICAL);
  const sh = eventsOf(s, EV.SHIELD_HIT).filter((x) => x.u === SHIELD_LAYER.PARTS);
  check(near(m.partShield, armCap, 1e-6) && near(hp0 - partSum(m), 50, 1e-6) && sh.length === 1,
    'physical hit: only the physical capacity absorbs, the rest reaches the part (SHIELD_HIT u = PARTS)',
    `shield ${m.partShield.toFixed(1)}, part lost ${(hp0 - partSum(m)).toFixed(1)}`);
  const hp1 = partSum(m);
  hit(s, m, core, 20, DAMAGE_KIND.PHYSICAL);
  check(near(hp1 - partSum(m), 20, 1e-6) && near(m.partShield, armCap), 'physical hit with only energy capacity left: no absorption');
  s.events.clear();
  hit(s, m, core, armCap + 10, DAMAGE_KIND.ENERGY);
  check(m.partShield === 0 && eventsOf(s, EV.PART_SHIELD_DOWN).length === 1, 'energy hit empties the rest: PART_SHIELD_DOWN');
  // es: energy only
  const ehp = partSum(e);
  hit(s, e, e.def.corePart, 30, DAMAGE_KIND.PHYSICAL);
  const afterPhys = partSum(e);
  hit(s, e, e.def.corePart, 30, DAMAGE_KIND.ENERGY);
  check(near(ehp - afterPhys, 30, 1e-6) && near(afterPhys, partSum(e)) && near(e.partShield, armCap - 30),
    'EnergyShield: physical passes, energy is absorbed');
  // recharge and a lost arm
  const before = m.partShield;
  for (let i = 0; i < s.hz; i++) s.step(null);
  const regen = getPart(catalog, 'PowerShield.legs').abilities[0].regenPerSecond + getPart(catalog, 'EnergyShield.arm').abilities.find((a) => a.type === 'shield').regenPerSecond;
  check(near(m.partShield - before, regen, 0.05), 'recharge: the parts\' regenPerSecond add up, no delay', `+${(m.partShield - before).toFixed(2)} / s`);
  const armPart = m.def.mounts[0].part;
  hit(s, m, armPart, 1e6, DAMAGE_KIND.PHYSICAL);
  check(m.partHp[armPart] <= 0 && near(m.partShieldMax, legCap) && m.partShield <= legCap + 1e-9,
    'the EnergyShield arm shot off: its share of the pool is gone at once', `max ${m.partShieldMax}`);
  s.reset(7);
  check(near(m.partShieldMax, legCap + armCap) && near(m.partShield, legCap + armCap), 'new round: full pool again');
  const ro = shieldReadout(m, { value: 0, max: 0 });
  check(near(ro.value, m.shield + m.partShield) && near(ro.max, m.shieldMax + m.partShieldMax), 'HUD readout = reactor + part shield');
}

function areaShieldChecks() {
  section('Area shield');
  const b = balanceWith({ ff: { torso: 'ForceField.torso' }, p: {} });
  const s = duel(b, ['ff', 'p', 'p', 'p']);
  if (s.mechs.length < 4) { check(false, 'area shield: 4 mechs in the duel arena', `${s.mechs.length}`); return; }
  const [f, a, x, n] = s.mechs;
  a.team = f.team; x.team = f.team;   // a, x allies; n enemy
  place(f, LANE_X, 80, 0); place(a, LANE_X, 60, 0); place(x, LANE_X, 80 - 45, 0); place(n, LANE_X, 70, Math.PI);
  const full = f.areaShieldMax;
  check(full > 0 && near(f.areaShieldRadius, getPart(catalog, 'ForceField.torso').abilities[0].radius), 'bearer: area pool and radius',
    `pool ${full}, radius ${f.areaShieldRadius}`);
  const ha = partSum(a);
  s.events.clear();
  hit(s, a, a.def.corePart, 100);
  const ev = eventsOf(s, EV.SHIELD_HIT).filter((e) => e.u === SHIELD_LAYER.AREA);
  check(near(partSum(a), ha) && near(f.areaShield, full - 100) && ev.length === 1 && ev[0].v === 0,
    'ally at 20 m: the bearer\'s pool takes the hit (SHIELD_HIT u = AREA, v = bearer)');
  const hx = partSum(x), hn = partSum(n);
  hit(s, x, x.def.corePart, 50);
  hit(s, n, n.def.corePart, 50);
  check(near(hx - partSum(x), 50) && near(hn - partSum(n), 50) && near(f.areaShield, full - 100),
    'ally at 45 m and an enemy at 10 m: not protected');
  const hf = partSum(f);
  hit(s, f, f.def.corePart, 30);
  check(near(partSum(f), hf) && near(f.areaShield, full - 130), 'the bearer itself is protected too');
}

function guardChecks() {
  section('Guard');
  const b = balanceWith({ g: { armL: 'Shield.arm' }, gg: { armL: 'Shield.arm', armR: 'Shield.arm' }, p: {} });
  const s = duel(b, ['g', 'gg', 'p']);
  const [g, gg, p] = s.mechs;
  place(g, LANE_X, 80, 0); place(gg, LANE_X, 60, 0); place(p, LANE_X, 40, 0);
  const gp = guardFactor(g, DAMAGE_KIND.PHYSICAL), ge = guardFactor(g, DAMAGE_KIND.ENERGY);
  check(near(gp, 0.85) && near(ge, 0.95), '[AB1 data] Shield arm: guard physical 0.85, energy 0.95', `${gp} / ${ge}`);
  check(near(guardFactor(gg, DAMAGE_KIND.PHYSICAL), Math.max(0.6, 0.85 * 0.85)), '[AB1 data] two Shield arms: product, not below guardMin');
  // from behind (no C8 arm shield cover): the torso takes 85 % of a plain mech's damage
  const before = g.partHp[g.def.corePart], pb = p.partHp[p.def.corePart];
  hit(s, g, g.def.corePart, 100, DAMAGE_KIND.PHYSICAL, g.x, g.z + 30);
  hit(s, p, p.def.corePart, 100, DAMAGE_KIND.PHYSICAL, p.x, p.z + 30);
  check(near(before - g.partHp[g.def.corePart], 85, 1e-6) && near(pb - p.partHp[p.def.corePart], 100, 1e-6),
    '[AB1 data] hit from behind: the guarded mech loses 85, the plain one 100');
  check(g.def.hasArmShield, '[AB1 data] Shield arm keeps its C8 arm shield (front cover)');
  hit(s, g, g.def.mounts[0].part, 1e6);
  check(guardFactor(g, DAMAGE_KIND.PHYSICAL) === 1, '[AB1 data] the Shield arm lost: no guard');
}

function evasionDeflectChecks() {
  section('Evasion and deflection');
  const b = balanceWith({ l: { torso: 'LightbendingTorso.torso' }, d: { torso: 'PhotonDeflectorTorso.torso', armL: 'PhotonDeflector.arm' }, p: {} });
  const s = duel(b, ['l', 'd', 'p']);
  const [l, d, p] = s.mechs;
  place(l, LANE_X, 80, 0); place(d, LANE_X, 60, 0); place(p, LANE_X, 30, Math.PI);
  check(near(evasionChance(s, l), 0.15), '[AB1 data] Lightbending: evasion chance 0.15');
  let ev = 0;
  for (let i = 0; i < SAMPLES; i++) if (avoidHit(s, l, 2, AVOID_SRC.PROJECTILE, null, l.x, 3, l.z, p.x, p.z) === AVOID.EVADED) ev++;
  check(ev / SAMPLES > 0.12 && ev / SAMPLES < 0.18, '[AB1 data] Lightbending evades ~15 % of hits', `${(ev / SAMPLES * 100).toFixed(1)} %`);
  check(avoidHit(s, p, 0, AVOID_SRC.PROJECTILE, null, p.x, 3, p.z, l.x, l.z) === AVOID.HIT, 'a mech without abilities: always hit (no roll)');
  const rngBefore = s.rng.state;
  avoidHit(s, p, 0, AVOID_SRC.STRIKE, null, p.x, 3, p.z, l.x, l.z);
  check(s.rng.state === rngBefore, 'no ability: the simulation rng is not drawn');
  check(near(deflectChance(d, false), 1 - 0.75 * 0.8) && deflectChance(d, true) === 0,
    'PhotonDeflector + PhotonDeflectorTorso: 1 - (1 - 0.25)(1 - 0.2) = 0.4, beams 0');
  let df = 0;
  for (let i = 0; i < SAMPLES; i++) if (avoidHit(s, d, 2, AVOID_SRC.PROJECTILE, null, d.x, 3, d.z, p.x, p.z) === AVOID.DEFLECTED) df++;
  check(df / SAMPLES > 0.36 && df / SAMPLES < 0.44, 'deflects ~40 % of projectiles', `${(df / SAMPLES * 100).toFixed(1)} %`);
  let strikes = 0;
  for (let i = 0; i < 200; i++) if (avoidHit(s, d, 2, AVOID_SRC.STRIKE, null, d.x, 3, d.z, p.x, p.z) !== AVOID.HIT) strikes++;
  check(strikes === 0, 'melee blows are never deflected');
  // a monster blow: evasion applies (MONSTER_HIT.EVADED)
  let mev = 0;
  for (let i = 0; i < 400; i++) {
    l.shield = 0;
    if (damageMechByMonster(s, l, 0.001, 0, 0, l.x, l.z - 5, l.x, 3, l.z - 2) === MONSTER_HIT.EVADED) mev++;
  }
  check(mev > 20 && mev < 100, '[AB1 data] monster blows: the mech evades too', `${mev} / 400`);
}

/** End to end: a projectile at a sure deflector (chance 1) flies back and hits its shooter; a laser beam tick does not */
function reflectChecks() {
  section('Deflection end to end');
  const sure = (beams) => ({
    ...balance.mechs.standard,
    abilities: { list: [{ slot: 'torso', type: 'deflect', chance: 1, beams }], guardMin: 0.6, deflectMax: 1, reflectFactor: 1 },
  });
  const b = { ...balance, mechs: { ...balance.mechs, dsure: sure(false), dbeam: sure(true) } };
  for (const id of ['dsure', 'dbeam']) {
    const s = duel(b, [id, 'standard']);
    const d = s.mechs[0], sh = s.mechs[1];
    place(d, LANE_X, 80, 0); place(sh, LANE_X, 30, Math.PI);
    s.commands[0].aimYaw = 0; s.commands[1].aimYaw = Math.PI;
    if (id === 'dsure') {
      const y = d.def.aimY;
      const pr = s.projectiles.spawn(sh.x, y, sh.z + 5, 0, 0, 100, 3, sh.team, sh.index, 30, WEAPON_KIND.projectile);
      const hpD = partSum(d) + d.shield, hpS = partSum(sh) + sh.shield;
      let deflected = 0, backHit = 0;
      for (let t = 0; t < 60 && s.projectiles.count > 0; t++) {
        s.step(null);
        deflected += eventsOf(s, EV.DEFLECTED).length;
        backHit += eventsOf(s, EV.HIT_MECH).filter((e) => e.a === sh.index && e.d === d.index).length
          + eventsOf(s, EV.SHIELD_HIT).filter((e) => e.b === sh.index && e.d === d.index).length;
      }
      check(pr !== null && deflected === 1 && backHit >= 1 && partSum(d) + d.shield >= hpD - 1e-6 && partSum(sh) + sh.shield < hpS,
        'a projectile on a deflector: DEFLECTED, flies back and hits its shooter, the deflector takes nothing',
        `deflected ${deflected}, back hits ${backHit}`);
    }
    // a beam tick (laser, energy) straight on the deflector
    const h = createHit();
    h.surface = SURFACE.MECH; h.index = d.index; h.zone = d.def.corePart; h.x = d.x; h.y = d.def.aimY; h.z = d.z;
    d.shield = 0; sh.shield = 0;
    const hpD = partSum(d), hpS = partSum(sh);
    s.events.clear();
    s.applyHit(sh.index, 10, sh.x, sh.z, h, true, false, true, DAMAGE_KIND.ENERGY);
    const defl = eventsOf(s, EV.DEFLECTED).length;
    if (id === 'dsure') {
      check(defl === 0 && near(hpD - partSum(d), 10, 1e-6), 'laser beam (beams: false): not deflected, the deflector takes it');
    } else {
      check(defl === 1 && near(partSum(d), hpD) && near(hpS - partSum(sh), 10, 1e-6), 'deflector with beams: the beam tick hits the shooter');
    }
  }
}

function regenChecks() {
  section('Self-repair');
  const b = balanceWith({ r: { torso: 'SelfRepair.torso' }, p: {} });
  const s = duel(b, ['r', 'p']);
  const [r, p] = s.mechs;
  place(r, LANE_X, 80, 0); place(p, LANE_X, -5, Math.PI);
  s.commands[0].aimYaw = 0; s.commands[1].aimYaw = Math.PI;
  const core = r.def.corePart;
  const a = getPart(catalog, 'SelfRepair.torso').abilities[0];
  hit(s, r, core, 100);
  const hurt = r.partHp[core];
  let repairEv = 0;
  for (let i = 0; i < Math.floor((a.outOfCombatDelay - 1) * s.hz); i++) { s.step(null); repairEv += eventsOf(s, EV.SELF_REPAIR).length; }
  check(near(r.partHp[core], hurt) && !r.regenOn, 'no repair before outOfCombatDelay s without a hit');
  for (let i = 0; i < 3 * s.hz; i++) { s.step(null); repairEv += eventsOf(s, EV.SELF_REPAIR).length; }
  const healed = r.partHp[core] - hurt;
  check(healed > a.hpPerSecond * 1.5 && healed < a.hpPerSecond * 2.5 && r.regenOn && repairEv === 1,
    'after the delay: hpPerSecond into the most damaged part (SELF_REPAIR on)', `+${healed.toFixed(2)} HP in ~2 s`);
  s.events.clear();
  hit(s, r, core, 1);
  s.step(null);
  check(!r.regenOn && r.regenIdle < 0.1, 'a hit stops it (quiet time from 0, SELF_REPAIR off)');
  const lostArm = r.def.mounts[0].part;
  hit(s, r, lostArm, 1e6);
  for (let i = 0; i < 7 * s.hz; i++) s.step(null);
  check(r.partHp[lostArm] <= 0, 'a lost arm never comes back');
}

function bonusChecks() {
  section('Damage bonus');
  const b = balanceWith({ h: { legs: 'HTHupgrade.legs' }, p: {} });
  const s = duel(b, ['h', 'p']);
  const [h, p] = s.mechs;
  check(near(attackFactor(h, { type: 'melee' }), 1.25) && attackFactor(h, { type: 'rapid' }) === 1 && attackFactor(p, { type: 'melee' }) === 1,
    'HTHupgrade: melee x1.25, ranged x1, no part = 1');
}

function determinismChecks() {
  section('Determinism and network');
  const b = balanceWith({
    a: { legs: 'PowerShield.legs', torso: 'LightbendingTorso.torso', armL: 'PhotonDeflector.arm', armR: 'GattlingGun.arm' },
    z: { torso: 'SelfRepair.torso', armL: 'EnergyShield.arm', armR: 'LaserRepeater.arm' },
  });
  const run = () => {
    const s = duel(b, ['a', 'z'], 11, true);
    for (let i = 0; i < 900; i++) s.step(null);
    return s.stateHash();
  };
  const h1 = run(), h2 = run();
  check(h1 === h2, 'AI vs AI with ability parts: same seed = same state hash', `${h1} / ${h2}`);
  const plain = balanceWith({ q: {}, w: { armR: 'GattlingGun.arm' } });
  const s = duel(plain, ['q', 'w'], 11, true);
  check(s.mechs.every((m) => m.def.abilities === NO_ABILITIES), 'Basic loadouts: no ability state in the hash (as before C83)');
  const keys = NET_QUANT.mechExtraFields.map((f) => f.key);
  check(['partShield', 'partShieldMax', 'areaShield'].every((k) => keys.includes(k)) && keys.length <= NET_SESSION.maxExtras,
    'snapshot extras carry partShield / partShieldMax / areaShield (within maxExtras)', `${keys.length} / ${NET_SESSION.maxExtras}`);
}

async function scanChecks() {
  section('Source');
  const src = await (await fetch('../src/sim/abilities.js')).text();
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const m = code.match(/Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|from\s+['"]three['"]|\bfetch\s*\(|localStorage/);
  check(!m, 'src/sim/abilities.js uses no forbidden API', m ? m[0] : '');
}

async function main() {
  const [stats, loadoutData, bal, models, arena] = await Promise.all([
    fetchJson(LOADOUT_DATA.stats), fetchJson(LOADOUT_DATA.loadout), fetchJson(LOADOUT_DATA.balance),
    fetchJson(LOADOUT_DATA.models), fetchJson('data/arenas/duel.json'),
  ]);
  balance = bal;
  duelArena = arena;
  catalog = buildCatalog({ stats, loadout: loadoutData, balance, models });
  const steps = [catalogChecks, summaryChecks, definitionChecks, partShieldChecks, areaShieldChecks, guardChecks,
    evasionDeflectChecks, reflectChecks, regenChecks, bonusChecks, determinismChecks, scanChecks];
  for (const step of steps) {
    try { await step(); } catch (err) { check(false, `${step.name} threw`, String(err?.stack ?? err)); }
  }
  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
