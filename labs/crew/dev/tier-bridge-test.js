// STEEL MEN: Crew - checks of block C146: the RTS -> FPS bridge of the arm weapons (src/loadout/catalog.js bridgeArms, data/loadout.json
// weaponScale.bridge). The Crew counterpart of the RTS tools/check-tiers.ps1, on the derived Crew weapons (sustained DPS):
//   1. data: RTS rules.tiers / rules.combat present, the bridge section, no clamped ratio (catalog warnings);
//   2. unified DPS: tierDps / tierEfficiency = the RTS formula (hand-computed GunMini / CannonTank of the synced data);
//   3. tier rules per faction and class (ranged / melee): every arm of tier N >= minStep x the best of a lower tier, >= tierFloor[N]
//      x the best T1, melee >= meleeStep x the best ranged arm of its tier; HP / armour of a higher tier never worse (arms: HP and
//      armour sum >= the best lower tier; every slot: HP and each armour type >= the worst part of the previous tier = RTS data);
//   4. level: the mean Crew sustained DPS of the guarded arms = meanDps;
//   5. an RTS change comes over: a T1 arm x1.5 damage -> its Crew DPS rises, the rules still hold; every RTS weapon x2 damage ->
//      the Crew DPS stay (calibration); determinism (two builds = the same weapons);
//   6. table before / after per faction (before = the pre-C146 formula: ratio = rtsDps / rtsDps(reference of the type), rtsDps =
//      (physical + energy) x burst / (cooldown + 0.5 x attackTime), clamp 0.5..2 - a copy kept here for the comparison only).
// Open dev/tier-bridge-test.html through the local server (port 8090). Prints ALL OK at the end.
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { buildCatalog, partsFor, tierFor, tierDps, tierEfficiency, sustainedDps, rtsTiers } from '../src/loadout/catalog.js';

const out = document.getElementById('out');
const tables = document.getElementById('tables');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const section = (title) => log(`\n<b>${title}</b>`);
const fetchJson = async (path) => (await fetch(new URL(path, LOADOUT_ROOT_URL))).json();
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-');
const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '-');
const REL_EPS = 1e-3;              // relative slack of the >= comparisons ([C146 round 2] the derived damage is rounded, round2)
const BUMP = 1.5;                  // x damage of the T1 arm in the propagation check
const GLOBAL = 2;                  // x damage of every RTS weapon in the calibration check
const PRE_C146 = { attackWeight: 0.5, ratioMin: 0.5, ratioMax: 2 };   // the old formula (table "before" only)

const clone = (o) => JSON.parse(JSON.stringify(o));

/** [C146 round 2] An arm the tier rules cover, as the RTS script: no area weapon, none that cannot hit the ground */
function ruledArm(stats, p) {
  const w = stats.parts[p.set]?.arm?.weapons?.[0] ?? {};
  const targets = w.targets ?? stats.defaults?.weapon?.targets ?? ['ground'];
  return w.class !== 'area' && targets.includes('ground');
}

/** Guarded weapon arms of a faction: [{ part, tier, cls, dps (Crew sustained) }] */
function armsOf(catalog, faction, excluded, stats) {
  return partsFor(catalog, faction, 'arm')
    .filter((p) => p.weapon && !excluded.has(p.set) && ruledArm(stats, p))
    .map((p) => ({ part: p, tier: tierFor(p, faction), cls: p.weapon.type === 'fist' ? 'melee' : 'ranged', dps: p.weapon.sustainedDps }));
}

/** Rule violations of a catalog (empty = all hold) */
function violations(catalog, stats, B) {
  const K = stats.rules?.tiers ?? {};
  const excluded = new Set(B.excludedSets ?? K.excludedSets ?? []);
  const minStep = B.guard?.minStep ?? K.minStep ?? 1;
  const meleeStep = B.guard?.meleeStep ?? 1;
  const floors = B.guard?.tierFloor ?? {};
  const bad = [];
  const ge = (a, b) => a >= b * (1 - REL_EPS);
  for (const f of catalog.factionIds) {
    const arms = armsOf(catalog, f, excluded, stats);
    const tiers = [...new Set(arms.map((a) => a.tier))].sort((p, q) => p - q);
    for (const cls of ['ranged', 'melee']) {
      const of = (pred) => arms.filter((a) => a.cls === cls && pred(a));
      const t1 = of((a) => a.tier === tiers[0]);
      for (const t of tiers.slice(1)) {
        const lo = of((a) => a.tier < t), hi = of((a) => a.tier === t);
        if (lo.length === 0 || hi.length === 0) continue;
        const loMax = Math.max(...lo.map((a) => a.dps)), hiMin = Math.min(...hi.map((a) => a.dps));
        if (!ge(hiMin, minStep * loMax)) bad.push(`DPS ${f} ${cls} T${t}: min ${f1(hiMin)} < ${minStep} x lower max ${f1(loMax)}`);
        const t1Max = t1.length > 0 ? Math.max(...t1.map((a) => a.dps)) : 0;
        if (Number.isFinite(floors[t]) && !ge(hiMin, floors[t] * t1Max)) bad.push(`FLOOR ${f} ${cls} T${t}: min ${f1(hiMin)} < ${floors[t]} x best T1 ${f1(t1Max)}`);
        // arm HP / armour sum of the higher tier >= the best lower tier (RTS rule "ARM HP / ARM ARMOR", catalog HP)
        const loHp = Math.max(...lo.map((a) => a.part.rtsHp)), hiHp = Math.min(...hi.map((a) => a.part.rtsHp));
        if (hiHp < loHp) bad.push(`ARM HP ${f} ${cls} T${t}: ${hiHp} < lower max ${loHp} (RTS data)`);
        const sum = (a) => a.part.armor.physical + a.part.armor.energy;
        const loA = Math.max(...lo.map(sum)), hiA = Math.min(...hi.map(sum));
        if (hiA < loA) bad.push(`ARM ARMOR ${f} ${cls} T${t}: ${hiA} < lower max ${loA} (RTS data)`);
      }
    }
    for (const t of tiers) {
      const m = arms.filter((a) => a.cls === 'melee' && a.tier === t), r = arms.filter((a) => a.cls === 'ranged' && a.tier === t);
      if (m.length === 0 || r.length === 0) continue;
      const mMin = Math.min(...m.map((a) => a.dps)), rMax = Math.max(...r.map((a) => a.dps));
      if (!ge(mMin, meleeStep * rMax) || mMin <= rMax) bad.push(`MELEE ${f} T${t}: melee min ${f1(mMin)} <= ${meleeStep} x ranged max ${f1(rMax)}`);
    }
    // floor of every slot: HP and each armour type >= the WORST part of the immediately previous tier, same slot and
    // faction (RTS rule: ../steel-mans/docs/roadmap/part-tiers.md kap. 3 bod 2, tab. 5.3; check-tiers.ps1 part 3 'floor').
    // [C146 round 2, RTS via coordinator] Basic counts as T1 of every slot (tier < 1 -> 1), excludedSets do NOT apply here
    // (they are for the weapon efficiency only); utility parts may have the HP / armour of the lower tier
    for (const sec of ['legs', 'torso', 'arm']) {
      const ps = partsFor(catalog, f, sec).map((p) => ({ p, t: Math.max(1, tierFor(p, f)) }));
      const ts = [...new Set(ps.map((x) => x.t))].sort((p, q) => p - q);
      for (let i = 1; i < ts.length; i++) {
        const prev = ps.filter((x) => x.t === ts[i - 1]);
        for (const x of ps.filter((y) => y.t === ts[i])) {
          for (const [k, get] of [['hp', (p) => p.rtsHp], ['armor.physical', (p) => p.armor.physical], ['armor.energy', (p) => p.armor.energy]]) {
            const mn = Math.min(...prev.map((y) => get(y.p)));
            if (get(x.p) < mn) bad.push(`SLOT FLOOR ${f} ${sec} T${ts[i]} ${x.p.set}: ${k} ${get(x.p)} < T${ts[i - 1]} min ${mn} (RTS data)`);
          }
        }
      }
    }
  }
  return bad;
}

/** RTS weapon of a set's arm with the stats defaults (old formula of the table "before") */
function oldRtsDps(stats, set) {
  const d = stats.defaults?.weapon ?? {};
  const w = stats.parts[set]?.arm?.weapons?.[0];
  if (!w) return 0;
  const dmg = (w.damage?.physical ?? d.damage?.physical ?? 0) + (w.damage?.energy ?? d.damage?.energy ?? 0);
  const burst = Math.max(1, w.burst ?? d.burst ?? 1);
  return (dmg * burst) / ((w.cooldown ?? d.cooldown ?? 1) + (w.attackTime ?? d.attackTime ?? 1.5) * PRE_C146.attackWeight);
}

/** The table before / after of a faction */
function table(catalog, stats, loadout, balance, faction) {
  const refs = loadout.weaponScale.references;
  const rows = partsFor(catalog, faction, 'arm').filter((p) => p.weapon)
    .map((p) => ({ p, tier: tierFor(p, faction) }))
    .sort((a, b) => (a.p.weapon.type === 'fist') - (b.p.weapon.type === 'fist') || a.tier - b.tier || a.p.weapon.sustainedDps - b.p.weapon.sustainedDps);
  const html = rows.map(({ p, tier }) => {
    const W = p.weapon;
    const refSet = refs[W.type]?.split('.')[0];
    const oldRatio = Math.min(PRE_C146.ratioMax, Math.max(PRE_C146.ratioMin, oldRtsDps(stats, p.set) / oldRtsDps(stats, refSet)));
    const base = balance.weapons[W.type];
    const before = sustainedDps(base) * oldRatio;
    return `<tr><td>${p.set}</td><td>${W.type === 'fist' ? 'melee' : 'ranged'} (${W.type})</td><td>T${tier}</td><td>${f2(oldRatio)}</td>`
      + `<td>${f1(before)}</td><td>${f1(W.rtsEff)}</td><td>${f1(W.fpsEff)}</td><td class="${W.lifted ? 'lift' : ''}">${f1(W.value)}</td>`
      + `<td>${f2(W.ratio)}</td><td>${f1(W.sustainedDps)}</td><td>${f1(W.dps)}</td><td>${f1(before > 0 ? W.sustainedDps / before : NaN)}</td>`
      + `<td>${p.rtsHp}</td><td>${p.armor.physical + p.armor.energy}</td></tr>`;
  }).join('');
  tables.insertAdjacentHTML('beforeend', `<h3>${faction}</h3><table><tr><th>set</th><th>class</th><th>tier</th><th>old ratio</th>`
    + `<th>old DPS</th><th>RTS eff</th><th>FPS eff</th><th>value (guard)</th><th>ratio</th><th>Crew DPS</th><th>burst DPS</th><th>x</th>`
    + `<th>RTS HP</th><th>armour</th></tr>${html}</table>`);
}

async function main() {
  const [stats, loadout, balance, models] = await Promise.all([
    fetchJson(LOADOUT_DATA.stats), fetchJson(LOADOUT_DATA.loadout), fetchJson(LOADOUT_DATA.balance), fetchJson(LOADOUT_DATA.models).catch(() => null),
  ]);
  const B = loadout.weaponScale?.bridge ?? null;
  const catalog = buildCatalog({ stats, loadout, balance, models });

  section('1. Data');
  check(!!stats.rules?.tiers && !!stats.rules?.combat?.accuracy, 'RTS rules.tiers and rules.combat.accuracy present (data/rts/stats.json)');
  check(!!B && Number.isFinite(B.meanDps) && !!B.guard, 'data/loadout.json weaponScale.bridge present');
  // [C146 round 3, review] a missing key would silently switch the cone bonus off (the RTS script has 0.5 in its code)
  check(Number.isFinite(B?.rtsFormula?.coneTargetShare), 'weaponScale.bridge.rtsFormula.coneTargetShare present (check-tiers.ps1 0.5)',
    String(B?.rtsFormula?.coneTargetShare));
  const clamped = catalog.warnings.filter((w) => w.includes('clamped'));
  check(clamped.length === 0, 'no bridge ratio clamped (weaponScale.damageRatioMin / Max)', clamped.join('; '));

  section('2. Unified DPS = the RTS formula (tools/check-tiers.ps1)');
  const combat = stats.rules.combat;
  const acc = combat.accuracy;
  const raw = (set) => {   // the catalog's own RTS weapon of a set's arm, via its tierEfficiency on a plain copy
    const w = stats.parts[set].arm.weapons[0];
    return { id: w.id, class: w.class ?? 'ranged', physical: w.damage?.physical ?? 0, energy: w.damage?.energy ?? 0, burst: w.burst ?? 1,
      range: w.range, attackTime: w.attackTime ?? stats.defaults.weapon.attackTime, cooldown: w.cooldown ?? stats.defaults.weapon.cooldown,
      accuracy: w.accuracy ?? 1, splash: w.splashRadius ?? 0, effects: w.effects ?? [], homing: w.homing === true, pierce: w.pierce ?? null,
      hitType: w.hitType ?? '', cone: w.cone ?? null, targets: w.targets ?? stats.defaults.weapon.targets ?? ['ground'],
      accuracyOptimalRange: w.accuracyOptimalRange ?? null, accuracyLongFactor: w.accuracyLongFactor ?? null };
  };
  for (const set of ['GunMini', 'CannonTank']) {
    const w = raw(set);
    const avg = w.accuracy * (acc.optimalRangeFactor + ((1 - acc.optimalRangeFactor) * (1 + acc.longRangeFactor)) / 2);
    const hand = ((w.physical + w.energy) * w.burst * avg) / (w.attackTime + w.cooldown);
    check(Math.abs(tierDps(w, combat) - hand) < 1e-9, `tierDps ${set} = damage x burst x avg accuracy / (attackTime + cooldown)`, `${f2(tierDps(w, combat))} / ${f2(hand)}`);
    const e = tierEfficiency(w, rtsTiers(stats, B), combat);
    const kr = (w.range / stats.rules.tiers.rangeRef) ** stats.rules.tiers.rangeWeight;
    check(Math.abs(e.kr - kr) < 1e-9 && Math.abs(e.eff - e.dps * e.kr * e.ka * e.ke) < 1e-9, `tierEfficiency ${set}: range term and product`, `eff ${f2(e.eff)}`);
    check(Math.abs(catalog.parts[`${set}.arm`].weapon.rtsEff - Math.round(e.eff * 100) / 100) < 1e-9, `catalog ${set}.arm rtsEff = tierEfficiency with RTS rules.tiers`);
  }

  section('3. Tier rules on the Crew weapons (per faction)');
  const bad = violations(catalog, stats, B);
  // [C146 round 2] the slot floor follows the RTS rule exactly (Basic = T1, only the previous tier, no excludedSets): QA
  // round 1's 37 legs / torso came from the old test (excluded Basic, own tiers), so it is a check again (RTS coordinator)
  const slotBad = bad.filter((s) => s.startsWith('SLOT FLOOR'));
  const dataBad = bad.filter((s) => s.endsWith('(RTS data)') && !slotBad.includes(s));
  const crewBad = bad.filter((s) => !s.endsWith('(RTS data)'));
  check(crewBad.length === 0, 'Crew DPS: T1 < T2 < T3 (minStep, tierFloor), melee > ranged (meleeStep) in every faction', crewBad.join('; '));
  check(dataBad.length === 0, 'arm HP / armour of a higher tier never worse (RTS data, catalog)', dataBad.join('; '));
  check(slotBad.length === 0, 'every slot: HP and each armour type of tier N >= the worst part of tier N - 1 (Basic = T1, RTS rule)',
    slotBad.join('; '));
  // melee vs ranged of the same tier (user round 2: melee clearly stronger) - printed
  for (const f of catalog.factionIds) {
    const arms = armsOf(catalog, f, new Set(B.excludedSets ?? stats.rules.tiers.excludedSets ?? []), stats);
    const tiers = [...new Set(arms.map((a) => a.tier))].sort((p, q) => p - q);
    const parts = tiers.map((t) => {
      const best = (cls) => Math.max(0, ...arms.filter((a) => a.cls === cls && a.tier === t).map((a) => a.dps));
      const r = best('ranged');
      return `T${t} melee ${f1(best('melee'))} / ranged ${f1(r)}${r > 0 ? ` = x${f2(best('melee') / r)}` : ''}`;
    });
    log(`     ${f}: ${parts.join(', ')}`);
  }
  const lifted = Object.values(catalog.parts).filter((p) => p.weapon?.lifted).map((p) => `${p.set} ${f1(p.weapon.fpsEff)}->${f1(p.weapon.value)}`);
  log(`     lifted by the guard: ${lifted.join(', ') || 'none'}`);

  section('4. Level');
  const excluded = new Set(B.excludedSets ?? stats.rules.tiers.excludedSets ?? []);
  // [C146 round 3, review] the same arms as the catalog's calibration (bridgeArms: no excluded set, no area, ground)
  const guarded = Object.values(catalog.parts).filter((p) => p.weapon && !excluded.has(p.set) && ruledArm(stats, p));
  const mean = guarded.reduce((s, p) => s + sustainedDps(catalog.weapons[p.weapon.id]), 0) / guarded.length;
  check(Math.abs(mean - B.meanDps) < 0.5, `mean Crew sustained DPS of the ${guarded.length} guarded arms = meanDps ${B.meanDps}`, f2(mean));
  check(guarded.every((p) => Math.abs(sustainedDps(catalog.weapons[p.weapon.id]) - p.weapon.value * catalog.bridge.dpsPerEff * (B.typeWeight?.[p.weapon.type] ?? 1)) < 0.05 * Math.max(1, p.weapon.sustainedDps)),
    'every arm: Crew sustained DPS = value x typeWeight x dpsPerEff', `dpsPerEff ${f2(catalog.bridge.dpsPerEff)}`);

  section('5. RTS changes come over by themselves');
  const again = buildCatalog({ stats: clone(stats), loadout: clone(loadout), balance: clone(balance), models });
  check(JSON.stringify(again.weapons) === JSON.stringify(catalog.weapons), 'determinism: two builds give the same weapons');
  // a T1 ranged arm of some faction x BUMP damage
  const t1 = guarded.find((p) => p.weapon.type !== 'fist' && catalog.factionIds.some((f) => tierFor(p, f) === 1));
  if (t1) {
    const s2 = clone(stats);
    const w = s2.parts[t1.set].arm.weapons[0];
    for (const k of ['physical', 'energy']) if (Number.isFinite(w.damage?.[k])) w.damage[k] *= BUMP;
    const c2 = buildCatalog({ stats: s2, loadout, balance, models });
    const rel = (c) => c.parts[t1.id].weapon.sustainedDps / B.meanDps;
    check(rel(c2) > rel(catalog), `${t1.set} (T1) x${BUMP} RTS damage -> its Crew DPS rises`, `${f1(catalog.parts[t1.id].weapon.sustainedDps)} -> ${f1(c2.parts[t1.id].weapon.sustainedDps)}`);
    const bad2 = violations(c2, s2, B).filter((s) => !s.endsWith('(RTS data)'));
    check(bad2.length === 0, 'the tier rules still hold after the change (the guard lifts the higher tiers)', bad2.join('; '));
  } else check(false, 'a T1 ranged arm for the propagation check');
  const s3 = clone(stats);
  for (const sets of Object.values(s3.parts)) {
    for (const sec of Object.values(sets ?? {})) {
      for (const w of sec?.weapons ?? []) {
        for (const k of ['physical', 'energy']) if (Number.isFinite(w.damage?.[k])) w.damage[k] *= GLOBAL;
        for (const e of w.effects ?? []) {   // burn is damage too (tierDps adds it)
          for (const k of ['physical', 'energy']) if (Number.isFinite(e.damagePerSecond?.[k])) e.damagePerSecond[k] *= GLOBAL;
        }
      }
    }
  }
  const c3 = buildCatalog({ stats: s3, loadout, balance, models });
  const drift = guarded.filter((p) => Math.abs(c3.parts[p.id].weapon.sustainedDps - p.weapon.sustainedDps) > 0.05);   // ratio 4 decimals + round2
  check(drift.length === 0, `every RTS weapon x${GLOBAL} damage -> the Crew arm DPS stay (calibration to meanDps)`, drift.map((p) => p.set).join(', '));

  section('6. Before / after (tables below)');
  for (const f of catalog.factionIds) table(catalog, stats, loadout, balance, f);
  log('     columns: old ratio / old DPS = pre-C146 (sustained), RTS eff = rules.tiers, FPS eff = bridge weights, value = after the guard'
    + ' (yellow = lifted), ratio / Crew DPS = sustained after C146, burst DPS = damage / fireInterval (dps), x = after / before');

  log(`\n<b>${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}</b>`);
}

main().catch((e) => { check(false, 'test crashed', e.stack ?? String(e)); log(`\n<b><span class="bad">${failures} FAILED</span></b>`); });
