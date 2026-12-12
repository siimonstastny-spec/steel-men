// STEEL MEN: Crew - checks of block C88 (weapon effects from the RTS GLB models): data/rts/fxModels.json against
// data/rts/stats.json (every RTS weapon Crew uses has an entry - `unmapped` lists the ones without), every model of the
// data loads (44 GLB: muzzle / impact with their clip, projectiles with a mesh and the scale_mode the code expects),
// the Crew weapon id -> rtsId rule (w_<Set>, slot weapons' rtsId) matches the workshop catalog, the stock weapon
// aliases resolve, the simulation never reads its visual p.fx field. Result: ALL OK / FAIL <n>.
// Open dev/fx-test.html through the local server (port 8090).
import { WEAPON_FX, GRAPHICS } from '../src/config.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { buildCatalog } from '../src/loadout/catalog.js';
import { FxLibrary } from '../src/view/fx/FxLibrary.js';
import { loadWeaponFxMap, impactClass } from '../src/view/fx/WeaponFxMap.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
  return ok;
};
const section = (title) => log(`\n<b>${title}</b>`);
const fetchJson = async (path) => (await fetch(new URL(path, LOADOUT_ROOT_URL))).json();
const fetchText = async (path) => (await fetch(new URL(path, LOADOUT_ROOT_URL))).text();

const EXPECTED_FILES = 44;
const SCALE_MODES = { Proj_Flame: 'length', Proj_EmpWave: 'radius', Proj_Laser: 'beam', Proj_Arc: 'beam', Proj_Rocket: 'size' };

async function main() {
  const map = await loadWeaponFxMap();
  const lib = new FxLibrary();

  section('Map (fxModels.json x stats.json)');
  check(map.files.size === EXPECTED_FILES, `model files in the data: ${map.files.size}`, `expected ${EXPECTED_FILES}`);
  check(map.usedRts.length > 0, `RTS weapons Crew uses (first weapon of every part arm / torso / legs): ${map.usedRts.length}`);
  check(map.unmapped.length === 0, 'every used RTS weapon has an effect entry',
    map.unmapped.length ? `unmapped: ${map.unmapped.join(', ')}` : 'unmapped: []');
  check(map.problems.length === 0, 'every named model is in the files list', map.problems.join('; '));
  const allData = Object.keys(map.data.weapons ?? {});
  log(`<span class="dim">fxModels.json weapons: ${allData.length}; not used by Crew parts: ${allData.filter((id) => !map.usedRts.includes(id)).join(', ')}</span>`);

  section('Models (44 GLB)');
  await lib.load(map.modelList());
  const missing = [...map.files.keys()].filter((n) => !lib.get(n));
  check(missing.length === 0, `all models loaded (${map.files.size - missing.length}/${map.files.size})`,
    missing.map((n) => `${n}: ${lib.failed.get(n) ?? 'missing'}`).join('; '));
  for (const [name] of map.files) {
    const e = lib.get(name);
    if (!e) continue;
    if (name.startsWith('Muzzle_') || name.startsWith('Impact_')) {
      const want = name.startsWith('Muzzle_') ? '__fire' : '__hit';
      const ok = e.clips.some((c) => c.name.endsWith(want));
      if (!ok) check(false, `${name}: clip *${want}`, e.clips.map((c) => c.name).join(', ') || 'no clips');
      if (name.startsWith('Impact_') && !(Number(e.extras.radius_ref) > 0)) check(false, `${name}: extras radius_ref`);
    } else {
      let mesh = false;
      e.root.traverse((o) => { if (o.isMesh) mesh = true; });
      if (!mesh) check(false, `${name}: has a mesh`);
      const mode = e.extras.scale_mode ?? (e.extras.fx_shape === 'beam' ? 'beam' : 'size');
      if (SCALE_MODES[name] && SCALE_MODES[name] !== mode) check(false, `${name}: scale_mode ${mode}`, `expected ${SCALE_MODES[name]}`);
    }
  }
  check(true, 'clips / meshes / scale modes checked (failures listed above)');

  section('Every used weapon -> loaded models');
  let bad = 0;
  for (const id of map.usedRts) {
    const v = map.forRts(id);
    if (!v) continue;
    const names = [v.projectile, v.muzzle, v.impact].filter(Boolean);
    const miss = names.filter((n) => !lib.get(n));
    if (miss.length || !v.impact) { bad++; check(false, id, `missing ${miss.join(', ') || 'impact'}`); }
    log(`<span class="dim">  ${id.padEnd(18)} ${String(v.family).padEnd(12)} ${String(v.projectile).padEnd(20)} ${String(v.muzzle).padEnd(20)} ${v.impact} (splash ${v.splash} -> ${impactClass(v.splash)})</span>`);
  }
  check(bad === 0, 'every used weapon resolves to loaded models');

  section('Crew weapon id -> rtsId (catalog)');
  const [stats, loadout, balance, models] = await Promise.all([
    fetchJson(LOADOUT_DATA.stats), fetchJson(LOADOUT_DATA.loadout), fetchJson(LOADOUT_DATA.balance),
    fetchJson(LOADOUT_DATA.models).catch(() => null),
  ]);
  const catalog = buildCatalog({ stats, loadout, balance, models });
  let arms = 0, aux = 0, wrong = [];
  for (const part of Object.values(catalog.parts)) {
    if (part.weapon) {
      arms++;
      const got = map.rtsIdOf({ id: part.weapon.id });
      if (got !== part.weapon.rtsId) wrong.push(`${part.id}: ${got} != ${part.weapon.rtsId}`);
    }
    if (part.auxWeapon) {
      aux++;
      const def = catalog.weapons?.[part.auxWeapon.id];
      const got = map.rtsIdOf(def?.aux ? { id: part.auxWeapon.id, rtsId: def.aux.rtsId } : { id: part.auxWeapon.id });
      if (got !== part.auxWeapon.rtsId) wrong.push(`${part.id} (slot): ${got} != ${part.auxWeapon.rtsId}`);
      if (!map.forRts(part.auxWeapon.rtsId)) wrong.push(`${part.id} (slot): no effect`);
    }
  }
  check(wrong.length === 0, `arm weapons (${arms}) and slot weapons (${aux}) find their rtsId and effect`, wrong.join('; '));
  const stock = Object.entries(WEAPON_FX.stockRtsIds ?? {});
  const badStock = stock.filter(([id, rts]) => !balance.weapons?.[id] || !map.forRts(rts)).map(([id]) => id);
  check(badStock.length === 0, `stock weapon aliases (${stock.map(([a, b]) => `${a}->${b}`).join(', ')})`, badStock.join(', '));
  check(map.rtsIdOf({ id: 'fist' }) === null && map.rtsIdOf({ id: 'turretGun' }) === null,
    'fist and the turret gun keep today\'s look (no rtsId)');

  section('Graphics tier');
  check(GRAPHICS.weaponFx?.minimal === 'simple' && GRAPHICS.weaponFx?.full === 'glb', 'GRAPHICS.weaponFx: minimal simple, full glb');

  section('Simulation never reads p.fx');
  const files = ['src/sim/projectiles.js', 'src/sim/ArenaSim.js', 'src/sim/auxWeapons.js', 'src/sim/weapons.js', 'src/sim/abilities.js'];
  const reads = [];
  for (const f of files) {
    const text = await fetchText(f);
    text.split('\n').forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');
      // allowed: writes `p.fx = …`, `p.fxId = …` and the field declaration `fx: null, fxId: 0`
      const stripped = code.replace(/\.fx(Id)?\s*=(?!=)/g, '').replace(/\bfx(Id)?:\s*(null|0)/g, '');
      if (/\.fx(Id)?\b/.test(stripped)) reads.push(`${f}:${i + 1}`);
    });
  }
  check(reads.length === 0, 'no read of p.fx / p.fxId in the simulation', reads.join(', '));

  lib.dispose();
  log(failures ? `\n<span class="bad">FAIL ${failures}</span>` : '\n<span class="ok">ALL OK</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">FAIL</span> ${err?.stack || err}`); });
