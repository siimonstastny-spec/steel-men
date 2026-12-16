// STEEL MEN: Crew - checks of block C136 (mech paint): the palette of data/paints.json, the bots' deal (distinct, not the
// humans' colours while the palette lasts, the same for a string seed and its uint32, independent of sim.rng), where the
// palette paints (co-op, Practice, free for all - not team modes), profile.paint (default, old profile, reload, bad id),
// the transfer code (round trip, a code without paint keeps it, a bad id refused) and the network pilot field.
// Open dev/paint-test.html through the local server (port 8090). The page restores the real profile at the end.
import { PROFILE, PROFILE_TRANSFER } from '../src/config.js';
import { PAINT_DEFAULT, PAINT_LIMITS } from '../src/config.js';
import { resolveMatch } from '../src/sim/match.js';   // [C136 QA] paintsApply over the real matches
import { NET_QUANT } from '../src/config/net.js';
import { dealPaints, paintsApply } from '../src/sim/paint.js';
import { seedFrom } from '../src/sim/Rng.js';
import { buildPaintPalette, buildSidePaints, campaignTeamColors, cleanPaintId, fallbackPalette, loadPaintPalette, loadSidePaints, paintColor,
  paintIndex } from '../src/cosmetics/paints.js';
import { applyTransferData, createPilot, getPaint, getPilotPaint, getTransferData, onPaintChange, reloadProfile, setActivePilot, setPaint,
  setPilotFactions, setPilotPaint } from '../src/core/Profile.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { cleanNetPilot } from '../src/net/matchSetup.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const section = (title) => log(`\n<b>${title}</b>`);

const KEY = PROFILE.storageKey;
const BACKUP_KEY = PROFILE_TRANSFER.backupKey;
function loadRaw(data) {
  if (data === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(data));
  return reloadProfile();
}
const distinct = (arr) => new Set(arr).size === arr.length;

async function main() {
  const backup = localStorage.getItem(KEY);
  const backupOfBackup = localStorage.getItem(BACKUP_KEY);
  try {
    // ---- palette ----
    section('Palette (data/paints.json)');
    const pal = await loadPaintPalette({ fresh: true });
    check(pal.problems.length === 0, 'the data file reads without problems', pal.problems.join('; '));
    check(pal.ids.length >= 10 && pal.ids.length <= PAINT_LIMITS.maxColors, '10..maxColors colours', String(pal.ids.length));
    check(distinct(pal.ids) && distinct(pal.colors), 'ids and colours all different');
    check(pal.defaultId === PAINT_DEFAULT.id && paintColor(pal, pal.defaultId) === PAINT_DEFAULT.color,
      'default = PAINT_DEFAULT (today\'s team blue)', `${pal.defaultId} #${paintColor(pal, pal.defaultId).toString(16)}`);
    check(paintIndex(pal, 'nope') === pal.ids.indexOf(pal.defaultId) && paintIndex(pal, null) === pal.ids.indexOf(pal.defaultId),
      'unknown / null id -> the default index');
    const bad = buildPaintPalette({ default: 'x', colors: [{ id: 'a', color: '#ff0000' }, { id: 'a', color: '#00ff00' },
      { id: 'B!', color: '#000000' }, { id: 'c', color: 'red' }] });
    check(bad.ids.join() === 'a' && bad.defaultId === 'a' && bad.problems.length === 3, 'garbage colours dropped, unknown default -> first');
    check(buildPaintPalette(null).ids.join() === fallbackPalette().ids.join(), 'no data -> the fallback palette');
    check(cleanPaintId('red') === 'red' && cleanPaintId('Red') === null && cleanPaintId(5) === null && cleanPaintId('x'.repeat(40)) === null,
      'cleanPaintId: shape only');

    // ---- where ----
    section('Where the palette paints');
    check(paintsApply({ coop: true }) && paintsApply({ coop: true, hunter: true }), 'co-op (Defense, Monster Hunter)');
    check(paintsApply({ practice: true }), 'Practice');
    check(paintsApply({ ffa: true, teamMatch: true }), 'free for all');
    check(!paintsApply({ teamMatch: true }) && !paintsApply({ tdm: {}, teamMatch: true }) && !paintsApply({ steelfront: true })
      && !paintsApply({ campaign: {} }) && !paintsApply(null), 'team modes / campaign / no match: team colours');
    check(paintsApply({ practice: { range: 1 } }), 'Practice as resolveMatch gives it (match.practice = an object)');
    // [C136 QA] the real matches of data/balance.json (+ data/steelfront.json; a small campaign script on the duel arena)
    const json = (p) => fetch(new URL(`../${p}`, import.meta.url)).then((r) => { if (!r.ok) throw new Error(`${p}: ${r.status}`); return r.json(); });
    const [balance, sf] = await Promise.all([json('data/balance.json'), json('data/steelfront.json')]);
    const script = { version: 1, id: 'pt1', arena: 'duel', difficulty: 'medium', player: { x: 0, z: 95 },
      zones: { a: { x: 0, z: 70, r: 6 } },
      groups: [{ id: 'e1', side: 'enemies', mech: 'gunner', count: 1, spawn: 'start', ai: false, points: [{ x: 0, z: -60 }] },
        { id: 'al', side: 'allies', mech: 'standard', count: 1, spawn: 'start', ai: false, points: [{ x: -20, z: 60 }] }],
      objectives: [{ id: 'kill', type: 'destroy', groups: ['e1'], text: 'campaign.goal.p2.aim', start: true }], triggers: [] };
    const real = [
      ['practice', true, () => resolveMatch(balance, 'practice', {})],
      ['defense', true, () => resolveMatch(balance, 'defense', {})],
      ['hunter', true, () => resolveMatch(balance, 'hunter', {})],
      ['ffa', true, () => resolveMatch(balance, 'ffa', {})],
      ['tdm', false, () => resolveMatch(balance, 'tdm', {})],
      ['duel', false, () => resolveMatch(balance, 'duel', {})],
      ['steelfront', false, () => resolveMatch({ ...balance, steelfront: sf }, 'steelfront', {})],
      ['campaign', false, () => resolveMatch(balance, 'campaign', { arena: 'duel', playerMech: 'standard',
        campaign: { mission: script.id, script, effects: {}, conditions: [] } })],
    ];
    for (const [mode, want, make] of real) {
      let m = null;
      let err = '';
      try { m = make(); } catch (e) { err = e?.message ?? String(e); }
      check(!!m && paintsApply(m) === want, `resolveMatch '${mode}': ${want ? 'palette' : 'team colours'}`, err);
    }

    // ---- deal ----
    section('Bots\' deal (src/sim/paint.js)');
    const n = pal.ids.length;
    const blue = paintIndex(pal, 'blue');
    const four = dealPaints('seed-A', [blue, -1, -1, -1], n);
    check(four[0] === blue, 'the human keeps its colour');
    check(distinct([...four]) && !four.slice(1).includes(blue), 'bots: distinct colours, never the human\'s', [...four].join());
    const again = dealPaints('seed-A', [blue, -1, -1, -1], n);
    check([...again].join() === [...four].join(), 'same seed -> same colours');
    const num = dealPaints(seedFrom('seed-A'), [blue, -1, -1, -1], n);
    check([...num].join() === [...four].join(), 'string seed and its uint32 (host / mirror) agree');
    let differs = false;
    for (let k = 0; k < 8 && !differs; k++) differs = dealPaints(`seed-${k}`, [blue, -1, -1, -1], n).join() !== four.join();
    check(differs, 'another seed -> other colours (random per match)');
    const two = dealPaints('s', [blue, blue, -1, -1, -1], n);
    check(two[0] === blue && two[1] === blue && !two.slice(2).includes(blue), 'two humans may share a colour; bots avoid it');
    const many = dealPaints('s', [blue, ...new Array(n * 2).fill(-1)], n);
    const firstBots = [...many.slice(1, n)];
    check(distinct(firstBots) && !firstBots.includes(blue), 'n - 1 bots: every free colour once');
    check(!many.slice(1).includes(blue), 'more bots than colours: repeats, still never the human\'s');
    const allHumans = dealPaints('s', [0, 1, -1], 2);
    check(allHumans[2] === 0 || allHumans[2] === 1, 'every colour worn by humans: a bot shares one');
    check(dealPaints('s', [99, -1], n)[0] === 0, 'a human index past the palette -> 0');
    const outBuf = new Int16Array(8);
    check(dealPaints('s', [blue, -1], n, outBuf) === outBuf, 'reuses the out buffer');

    // ---- profile ----
    // [C136 user answer 3] the paint is per pilot (pilot.paint), like the portrait
    section('pilot.paint');
    const { catalog } = await loadLoadoutData({ fresh: true });
    const fac = catalog.factionIds;
    setPilotFactions(fac, catalog.config.start.faction);
    loadRaw(null);
    check(getPaint() === PAINT_DEFAULT.id && !setPaint('red'), 'no pilot -> default, nothing to save');
    check(createPilot(0, { name: 'Alpha', faction: fac[0] }).ok && getPilotPaint(0) === PAINT_DEFAULT.id, 'new pilot -> default');
    check(createPilot(1, { name: 'Beta', faction: fac[0] }).ok, 'second pilot (active)');
    let heard = null;
    const off = onPaintChange((id) => { heard = id; });
    check(setPaint('red') && getPilotPaint(1) === 'red' && getPilotPaint(0) === PAINT_DEFAULT.id && heard === 'red',
      'setPaint paints the active pilot only and notifies');
    check(!setPaint('Bad!') && getPaint() === 'red', 'setPaint refuses a bad shape');
    heard = null;
    setActivePilot(0);
    check(getPaint() === PAINT_DEFAULT.id && heard === PAINT_DEFAULT.id, 'another pilot active -> its paint (listener called)');
    check(setPilotPaint(0, 'green') && getPilotPaint(0) === 'green', 'setPilotPaint(slot)');
    reloadProfile();
    check(getPilotPaint(0) === 'green' && getPilotPaint(1) === 'red', 'survives a reload (localStorage)');
    const stored = JSON.parse(localStorage.getItem(KEY));
    check(stored.pilots.slots[1].paint === 'red' && !('paint' in stored) && KEY.startsWith('steelMenCrew.'), 'stored with the pilot (steelMenCrew. key)');
    // migration: the first C136 version kept profile.paint per device -> every pilot without one gets it
    const old = structuredClone(stored);
    old.paint = 'orange';
    delete old.pilots.slots[0].paint;
    delete old.pilots.slots[1].paint;
    loadRaw(old);
    check(getPilotPaint(0) === 'orange' && getPilotPaint(1) === 'orange', 'old device paint -> every pilot');
    const older = structuredClone(old);
    delete older.paint;
    older.pilots.slots[0].paint = 'BAD id';
    loadRaw(older);
    check(getPilotPaint(0) === PAINT_DEFAULT.id && getPilotPaint(1) === PAINT_DEFAULT.id, 'profile from before C136 / garbage id -> default');
    loadRaw(stored);

    // ---- transfer ----
    section('Transfer code');
    check(!PROFILE_TRANSFER.keys.includes('paint'), 'no own transfer key (the paint goes with the pilots)');
    const data = getTransferData();
    check(data.pilots.slots[1].paint === 'red', 'getTransferData carries the pilots\' paint');
    setPaint('lime');
    check(applyTransferData(data) && getPilotPaint(1) === 'red' && getPilotPaint(0) === 'green', 'import brings the pilots\' paint back');
    const noPaint = structuredClone(data);
    for (const s of noPaint.pilots.slots) if (s) delete s.paint;
    check(applyTransferData(noPaint) && getPilotPaint(1) === PAINT_DEFAULT.id, 'a code without paint (older) is accepted: default');
    const firstC136 = { ...structuredClone(noPaint), paint: 'cyan' };
    check(applyTransferData(firstC136) && getPilotPaint(0) === 'cyan' && getPilotPaint(1) === 'cyan', 'a first-C136 code (data.paint) -> every pilot');
    const badPaint = structuredClone(data);
    badPaint.pilots.slots[1].paint = 'Bad!';
    check(applyTransferData(badPaint) && getPilotPaint(1) === PAINT_DEFAULT.id, 'a bad paint id never fails an import: default');
    off();

    // ---- campaign sides ----
    section('Campaign side colours (data/campaign/sides.json)');
    const sides = await loadSidePaints({ fresh: true });
    check(!!sides && sides.problems.length === 0, 'the data file reads without problems', sides?.problems.join('; '));
    const index = await json('data/campaign/missions/index.json');
    const missing = index.missions.filter((id) => !Object.hasOwn(sides.missions, id));
    check(missing.length === 0, 'every scripted mission has its sides', missing.join());
    const clash = index.missions.filter((id) => { const c = campaignTeamColors(sides, { id, bands: [] }); return c[0] === c[1]; });
    check(clash.length === 0, 'allies and enemies never share a colour', clash.join());
    const w5 = campaignTeamColors(sides, { id: 'w5', bands: ['civilians', 'venus', 'nobody'] });
    check(w5[0] === sides.palette.earth && w5[1] === sides.palette.venus, 'W5: allies in Earth colours (false flag), enemies Venus');
    check(w5[2] === sides.palette.civilian && w5[3] === sides.palette.venus && w5[4] === sides.defaults.neutral,
      'bands: mission / bands / palette by id / neutral default');
    const unknown = campaignTeamColors(sides, { id: 'zz', bands: [] });
    check(unknown[0] === sides.defaults.allies && unknown[1] === sides.defaults.enemies, 'a mission without an entry: defaults');
    check(campaignTeamColors(null, { id: 'w5' }) === null && campaignTeamColors(sides, null) === null, 'no data / no plan -> null (team colours)');
    const sb = buildSidePaints({ palette: { a: '#ff0000', 'b!': '#00ff00' }, defaults: { allies: 'a', enemies: '#0000ff', neutral: 'zz' },
      missions: { m: { allies: 'nope' } } });
    check(sb.defaults.allies === 0xff0000 && sb.defaults.enemies === 0x0000ff && !('neutral' in sb.defaults) && !('allies' in sb.missions.m)
      && sb.problems.length === 3, 'garbage side colours dropped');

    // ---- network ----
    section('Network');
    const p = cleanNetPilot({ name: 'A', level: 3, skills: {}, paint: 'orange' });
    check(p.paint === 'orange', 'cleanNetPilot keeps a paint id');
    check(!('paint' in cleanNetPilot({ name: 'A', level: 3, skills: {}, paint: '<b>' })), 'cleanNetPilot drops a bad one');
    check(NET_QUANT.version >= 35, 'protocol version bumped for C136', String(NET_QUANT.version));
  } catch (err) {
    check(false, 'exception', err?.stack ?? String(err));
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    if (backupOfBackup === null) localStorage.removeItem(BACKUP_KEY); else localStorage.setItem(BACKUP_KEY, backupOfBackup);
    reloadProfile();
    info('real profile restored');
  }
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

main();
