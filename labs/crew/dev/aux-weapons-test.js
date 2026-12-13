// STEEL MEN: Crew - checks of block C85 (torso / legs weapons of the RTS as the Q / E slots), headless: catalog (slot
// weapons in Crew units, behaviours, ammo from balance), loadout -> mech entry -> def.aux, and in the simulation: a volley
// costs one ammo + cooldown, empty slot, stopsToFire only while standing, howitzer shell (gravity, min range), EMP stun
// of a mech (stands, does not fire), service refill, bots use the slots, determinism, the state hash of a match without
// slot weapons unchanged by the block (no aux / stun in it), network (command flags u16, extras list, slot section in
// the snapshot), forbidden APIs in auxWeapons.js. Open dev/aux-weapons-test.html through the local server (port 8090).
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { createCommand } from '../src/sim/mech.js';
import { EV, SURFACE } from '../src/sim/events.js';
import { AUX_KIND, AUX_SLOT, AUX_STATUS, auxNeedsAmmo, auxStatus, auxWeaponOf, botAuxChoice, hasAux, refillAux, stunMech }
  from '../src/sim/auxWeapons.js';
import { InputDecoder, InputEncoder, INPUT_FLAGS } from '../src/tester/InputCodec.js';   // [C85 fix] replay v2 flags
import { GrowBytes } from '../src/tester/GrowBuffer.js';
import { ARENA_RULES, NET_QUANT, NET_SESSION } from '../src/config.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { buildCatalog, getPart } from '../src/loadout/catalog.js';
import { makeLoadout } from '../src/loadout/loadout.js';
import { buildBalancePatch, mergeBalancePatch } from '../src/loadout/convert.js';
import { CONTROL, EventHistory, createPacketWriter, createSnapshot, decodeSnapshot, encodeSnapshot, PacketReader }
  from '../src/net/protocol.js';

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

const BASE = { legs: 'Basic.legs', torso: 'Basic.torso', armL: 'Basic.arm', armR: 'Basic.arm' };
const RUN_TICKS = 900;

let catalog = null;
let balance = null;
let duelArena = null;

function place(m, x, z, yaw) {
  m.x = m.prevX = x; m.z = m.prevZ = z;
  m.legYaw = m.prevLegYaw = yaw;
  m.twist = m.prevTwist = 0;
}

function balanceWith(loadouts) {
  const entries = Object.entries(loadouts).map(([id, parts]) => {
    const l = { ...BASE, ...parts };
    return { id, loadout: makeLoadout('earth',l.legs, l.torso, l.armL, l.armR) };
  });
  const { patch, skipped } = buildBalancePatch(catalog, entries);
  if (skipped.length) throw new Error(`loadouts skipped: ${skipped.join(', ')}`);
  return mergeBalancePatch(balance, patch);
}

function duel(b, ids, seed = 7, brains = false) {
  const match = resolveMatch(b, 'duel', { playerMech: ids[0], enemyMechs: ids.slice(1), enemies: ids.length - 1 });
  return new ArenaSim({ balance: b, arena: duelArena, match, rules: ARENA_RULES, seed, createBrain: brains ? createBrain : null,
    autoPlayer: brains });
}

function eventsOf(sim, type) {
  const list = [];
  for (let i = 0; i < sim.events.count; i++) if (sim.events.list[i].type === type) list.push({ ...sim.events.list[i] });
  return list;
}

/** Runs until the player's slot k is READY (max n ticks; the start lift / countdown first) */
function untilReady(sim, cmd, k, n = 600) {
  for (let i = 0; i < n; i++) {
    if (auxStatus(sim.world.aux, sim.player, k) === AUX_STATUS.READY) return true;
    sim.step(cmd);
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------- catalog

function catalogChecks() {
  section('Catalog (RTS torso / legs weapons -> slot weapons)');
  const A = catalog.config.auxWeapons;
  check(!!A, 'data/loadout.json has the auxWeapons section');
  const cases = [
    ['ShoulderMissileTorso.torso', 'missile'], ['Howitzer.torso', 'shell'], ['EMP.torso', 'area'], ['Flak.torso', null],
  ];
  for (const [id, behavior] of cases) {
    const p = getPart(catalog, id);
    const a = p?.auxWeapon;
    check(!!a && (behavior === null || a.behavior === behavior) && catalog.weapons[a.id]?.aux,
      `${id}: slot weapon${behavior ? ` (${behavior})` : ''}`, JSON.stringify(a));
  }
  const h = getPart(catalog, 'Howitzer.torso')?.auxWeapon;
  check(h && h.stopsToFire && h.minRange > 0 && h.splash > 0 && h.ammo === balance.auxWeapons.weapons.howitzer.ammo,
    'Howitzer: stops to fire, min range, splash, ammo from balance');
  check(getPart(catalog, 'Basic.torso')?.auxWeapon === null && getPart(catalog, 'Basic.legs')?.auxWeapon === null,
    'Basic torso / legs: no slot weapon');
  const e = getPart(catalog, 'EMP.torso')?.auxWeapon;
  check(e && e.stun > 0, 'EMP: stun seconds from the RTS effect', JSON.stringify(e));
}

// ---------------------------------------------------------------------------------------------------------------- sim

function fireChecks() {
  section('Firing (ammo, cooldown, events)');
  const b = balanceWith({ a: { torso: 'ShoulderMissileTorso.torso' }, z: {} });
  const sim = duel(b, ['a', 'z']);
  const p = sim.player;
  const w = auxWeaponOf(p, AUX_SLOT.TORSO);
  check(!!w && w.behavior === AUX_KIND.MISSILE && auxWeaponOf(p, AUX_SLOT.LEGS) === null, 'def.aux: torso missile, legs empty');
  check(p.aux[0].ammo === w.ammo, 'full ammo at spawn', `${p.aux[0].ammo}`);
  const cmd = createCommand();
  check(untilReady(sim, cmd, 0), 'torso slot becomes READY');
  place(p, -50, 60, 0);
  place(sim.mechs[1], -50, 0, Math.PI);
  cmd.ability1 = true;
  sim.step(cmd);
  const fired = eventsOf(sim, EV.AUX_FIRE);
  check(fired.length >= 1 && fired[0].a === 0 && fired[0].b === p.index, 'AUX_FIRE on Q (a = slot 0, b = mech)', `${fired.length}`);
  check(p.aux[0].ammo === w.ammo - 1 && p.aux[0].cooldown > 0, 'one volley = one ammo, cooldown runs', `${p.aux[0].ammo}, ${p.aux[0].cooldown}`);
  check(auxStatus(sim.world.aux, p, 0) !== AUX_STATUS.READY, 'not ready again during the volley / cooldown');
  // empty: ammo 0 -> EMPTY, no shot; service refill
  for (let i = 0; i < w.burst * 4 + 2; i++) sim.step(cmd);
  p.aux[0].ammo = 0; p.aux[0].cooldown = 0; p.aux[0].burstLeft = 0;
  sim.step(cmd);
  check(auxStatus(sim.world.aux, p, 0) === AUX_STATUS.EMPTY && eventsOf(sim, EV.AUX_FIRE).length === 0, 'empty slot: no shot');
  check(auxNeedsAmmo(p), 'service: needs ammo');
  refillAux(p);
  check(p.aux[0].ammo === w.ammo && !auxNeedsAmmo(p), 'service refill: full again');
}

function stopChecks() {
  section('stopsToFire + howitzer shell');
  const b = balanceWith({ a: { torso: 'Howitzer.torso' }, z: {} });
  const sim = duel(b, ['a', 'z']);
  const p = sim.player;
  const w = auxWeaponOf(p, 0);
  const cmd = createCommand();
  untilReady(sim, cmd, 0);
  place(p, -50, 80, 0);
  place(sim.mechs[1], -50, 0, Math.PI);
  p.speed = 5;
  check(auxStatus(sim.world.aux, p, 0) === AUX_STATUS.STOP, 'moving: STOP (stopsToFire)');
  p.speed = 0; p.strafeSpeed = 0;
  check(auxStatus(sim.world.aux, p, 0) === AUX_STATUS.READY, 'standing: READY');
  cmd.ability1 = true;
  sim.step(cmd);
  const f = eventsOf(sim, EV.AUX_FIRE);
  check(f.length === 1 && f[0].d === AUX_KIND.SHELL && f[0].c > 0, 'howitzer: one shell, flight time in c', JSON.stringify(f[0]));
  let grav = false;
  for (let i = 0; i < sim.projectiles.count; i++) if (sim.projectiles.list[i].gravity > 0) grav = true;
  check(grav, 'the shell flies with gravity');
  check(w.minRange > 0 && w.splash > 0, 'howitzer: min range + splash prepared');
}

function stunChecks() {
  section('EMP stun');
  const b = balanceWith({ a: { torso: 'EMP.torso' }, z: { armR: 'GattlingGun.arm' } });
  const sim = duel(b, ['a', 'z']);
  const p = sim.player, o = sim.mechs[1];
  const cmd = createCommand();
  untilReady(sim, cmd, 0);
  place(p, -50, 40, 0);
  const w = auxWeaponOf(p, 0);
  place(o, -50, 40 - Math.max(1, w.splash * 0.5), Math.PI);
  cmd.ability1 = true;
  sim.step(cmd);
  check(eventsOf(sim, EV.EMP_BLAST).length === 1, 'EMP_BLAST on Q');
  const st = eventsOf(sim, EV.STUNNED);
  check(st.length >= 1 && st[0].b === SURFACE.MECH && st[0].a === o.index && o.stun > 0, 'the enemy mech in the radius is stunned', `${o.stun}`);
  check(p.stun === 0, 'the firing mech is not stunned');
  const c2 = createCommand();
  c2.throttle = 1; c2.turn = 1;
  const yaw = o.legYaw;
  check(o.stun <= sim.world.aux.stunMax, 'stun within stunMax');
  stunMech(sim, o, 1, p.index);
  sim.commands[1].throttle = 1; sim.commands[1].turn = 1; sim.commands[1].fireRight = true;
  sim.step(null);
  check(near(o.legYaw, yaw, 1e-9) && eventsOf(sim, EV.FIRE).every((e) => e.b !== o.index), 'stunned: no turning, no fire');
}

function botChecks() {
  section('Bots use the slots');
  const b = balanceWith({ a: { torso: 'ShoulderMissileTorso.torso' }, z: { torso: 'ShoulderMissileTorso.torso' } });
  // [C85 QA fix, verify defect 3] seed 5 alone: the bots see each other only within ~10 m (obstacles), under the
  // missiles' minRange 37.5 m, so they rightly hold fire. Several seeds (QA: 2, 3, 6, 7, 8 fire within 3600 ticks),
  // stopping at the first shot.
  let fired = 0, firedSeed = -1;
  for (const seed of [2, 3, 6, 7, 8]) {
    const sim = duel(b, ['a', 'z'], seed, true);
    for (let i = 0; i < RUN_TICKS * 4 && fired === 0; i++) { sim.step(null); fired += eventsOf(sim, EV.AUX_FIRE).length; }
    if (fired > 0) { firedSeed = seed; break; }
  }
  check(fired > 0, 'AI vs AI with missile torsos: slot shots happen', `${fired} (seed ${firedSeed})`);
  // [C85 fix, review defect 3] stock bots get a slot set with the share balance.auxWeapons.bots.share (own rng by seed)
  const B = balance.auxWeapons.bots;
  let withAux = 0, total = 0, player = 0, same = true;
  for (let seed = 1; seed <= 40; seed++) {
    const match = resolveMatch(balance, 'ffa', { enemies: 3 });
    const s = new ArenaSim({ balance, arena: duelArena, match, rules: ARENA_RULES, seed });
    const s2 = new ArenaSim({ balance, arena: duelArena, match, rules: ARENA_RULES, seed });
    if (hasAux(s.mechs[0].def)) player++;
    for (let i = 1; i < s.mechs.length; i++) {
      total++;
      if (hasAux(s.mechs[i].def)) withAux++;
      // [C85 QA fix, verify defect 2] two simulations hold their own weapon objects: compare the ids, not identity
      const a1 = s.mechs[i].def.aux, a2 = s2.mechs[i].def.aux;
      if (hasAux(s.mechs[i].def) !== hasAux(s2.mechs[i].def) || a1?.[0]?.id !== a2?.[0]?.id || a1?.[1]?.id !== a2?.[1]?.id) same = false;
    }
  }
  const share = total ? withAux / total : 0;
  check(withAux > 0 && Math.abs(share - B.share) < 0.15, 'stock bots: about bots.share of them carry a slot set', `${withAux}/${total}`);
  check(player === 0, 'mech 0 (the player) never gets a bot slot set');
  check(same, 'the same seed gives the same bot slot sets (host = client = replay)');
  const off = new ArenaSim({ balance, arena: duelArena, match: resolveMatch(balance, 'ffa', { enemies: 3 }), rules: ARENA_RULES,
    seed: 3, auxBots: false });
  check(off.mechs.every((m) => !hasAux(m.def)), 'auxBots: false (replay v1) - no bot slot sets');
  // [C86 fix, review-c86 point 3] team deathmatch choices: a bot keeps its slot set on its other loadout choices
  let bot = null, sb = null;
  for (let seed = 1; seed <= 40 && !bot; seed++) {
    sb = new ArenaSim({ balance, arena: duelArena, match: resolveMatch(balance, 'ffa', { enemies: 3 }), rules: ARENA_RULES, seed });
    bot = sb.mechs.find((m, i) => i > 0 && m.def.auxBotSet) ?? null;
  }
  const plain = bot ? Object.values(sb.world.mechs).find((d) => d.id !== bot.def.id && !hasAux(d)) : null;
  const chosen = plain ? botAuxChoice(bot.def, plain) : null;
  check(!!chosen && chosen !== plain && chosen.aux === bot.def.aux && chosen.id === plain.id && chosen.act === undefined
    && !hasAux(plain), 'TDM choice: a bot keeps its slot set on another loadout (a copy, the world definition untouched)',
    chosen ? `${plain.id}: ${chosen.aux.map((w) => w?.id ?? '-').join(' / ')}` : 'no bot with a set / no plain definition');
  const own = Object.values(sb.world.mechs).find((d) => hasAux(d));
  check(botAuxChoice(bot?.def, own ?? null) === (own ?? null) && botAuxChoice(sb.mechs[0].def, plain) === plain,
    'TDM choice: a choice with its own slot weapons / a mech without a set stays unchanged');
}

function codecChecks() {
  section('Tester input codec (ability1 / ability2, replay v2)');
  const enc = new InputEncoder(new GrowBytes());
  const cmd = createCommand();
  const seen = [];
  for (let t = 1; t <= 60; t++) {
    cmd.ability1 = t % 7 < 3; cmd.ability2 = t % 11 < 2; cmd.service = t % 13 === 0; cmd.fireLeft = t % 5 === 0;
    enc.push(t, cmd);
    seen.push([cmd.ability1, cmd.ability2, cmd.service, cmd.fireLeft].join());
  }
  const dec = new InputDecoder(enc.bytes.drain(true));
  const got = createCommand();
  let bad = 0;
  for (let t = 1; t <= 60; t++) {
    dec.advanceTo(t, got);
    if ([got.ability1, got.ability2, got.service, got.fireLeft].join() !== seen[t - 1]) bad++;
  }
  check(bad === 0 && INPUT_FLAGS.includes('ability1') && INPUT_FLAGS.includes('ability2'), 'ability1 / ability2 / service round-trip', `${bad} bad`);
  // a v1 stream (u8 flag byte, 6 flags): mask = flag bit only, flags 0x25 -> decodes unchanged
  const v1 = new Uint8Array([1, 0, 2, 0x25]);
  const d1 = new InputDecoder(v1);
  const c1 = createCommand();
  d1.advanceTo(1, c1);
  check(c1.legsAlign && !c1.sprint && c1.fireLeft && !c1.fireRight && c1.lockTarget && !c1.ability1 && !c1.ability2, 'a v1 flag byte still decodes');
}

function determinismChecks() {
  section('Determinism and the old hash');
  const b = balanceWith({ a: { torso: 'Howitzer.torso', legs: 'PlasmaLegs.legs' }, z: { torso: 'EMP.torso' } });
  const run = () => { const s = duel(b, ['a', 'z'], 11, true); for (let i = 0; i < RUN_TICKS; i++) s.step(null); return s.stateHash(); };
  const h1 = run(), h2 = run();
  check(h1 === h2, 'AI vs AI with slot weapons: same seed = same hash', `${h1} / ${h2}`);
  // no slot weapons: the hash must not depend on the slots (old replays / tests stay valid)
  const plain = balanceWith({ q: {}, w: { armR: 'GattlingGun.arm' } });
  const s1 = duel(plain, ['q', 'w'], 11, true);
  for (let i = 0; i < 300; i++) s1.step(null);
  const before = s1.stateHash();
  for (const m of s1.mechs) { m.aux[0].ammo = 99; m.aux[1].cooldown = 3; }
  check(s1.stateHash() === before, 'without slot weapons the slot state is not hashed (as before C85)');
}

function netChecks() {
  section('Network (protocol v21)');
  check(NET_QUANT.version >= 21, 'protocol version >= 21 (C85 slot section; later blocks raise it)');
  check(NET_QUANT.commandFlags.includes('ability1') && NET_QUANT.commandFlags.includes('ability2')
    && NET_QUANT.commandFlags.length <= 16, 'command flags: ability1 / ability2 (u16)');
  check(NET_SESSION.maxExtras === NET_QUANT.mechExtraFields.length && NET_QUANT.mechExtraFields.some((f) => f.key === 'stun'),
    'extras: one list, maxExtras = its length, stun in it', `${NET_SESSION.maxExtras}`);
  const b = balanceWith({ a: { torso: 'ShoulderMissileTorso.torso' }, z: {} });
  const sim = duel(b, ['a', 'z'], 3, true);
  for (let i = 0; i < 200; i++) sim.step(null);
  sim.player.aux[0].ammo = 5; sim.player.aux[0].cooldown = 2.5;
  const w = createPacketWriter();
  const client = { mechIndex: 1, ackCmdTick: 0, ackEventTick: 0, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(w, sim, client, sim.mechs.map(() => CONTROL.AI), new EventHistory(), 1, false);
  const snap = createSnapshot();
  const r = new PacketReader();
  const ok = r.attach(v.slice().buffer) && decodeSnapshot(r, snap);
  const s0 = snap.mechs[0];
  check(ok && s0.auxCount === 2 && s0.aux[0].ammo === 5 && near(s0.aux[0].cooldown, 2.5, 0.002) && snap.mechs[1].auxCount === 0,
    'snapshot: slot section of a mech with slot weapons (none for the other)', ok ? JSON.stringify(s0.aux[0]) : 'decode failed');
}

async function scanChecks() {
  section('Source');
  const src = await (await fetch('../src/sim/auxWeapons.js')).text();
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const m = code.match(/Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|from\s+['"]three['"]|\bfetch\s*\(|localStorage/);
  check(!m, 'src/sim/auxWeapons.js uses no forbidden API', m ? m[0] : '');
}

async function main() {
  const [stats, loadoutData, bal, models, arena] = await Promise.all([
    fetchJson(LOADOUT_DATA.stats), fetchJson(LOADOUT_DATA.loadout), fetchJson(LOADOUT_DATA.balance),
    fetchJson(LOADOUT_DATA.models), fetchJson('data/arenas/duel.json'),
  ]);
  balance = bal;
  duelArena = arena;
  catalog = buildCatalog({ stats, loadout: loadoutData, balance, models });
  const steps = [catalogChecks, fireChecks, stopChecks, stunChecks, botChecks, codecChecks, determinismChecks, netChecks,
    scanChecks];
  for (const step of steps) {
    try { await step(); } catch (err) { check(false, `${step.name} threw`, String(err?.stack ?? err)); }
  }
  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
