// STEEL MEN: Crew - checks of block C116 (monster / water / laser sounds) on the data alone, no Web Audio:
//  1. every file of every sound in data/sounds.json and DEFENSE_AUDIO.sounds (src/config/arena.js) loads (HTTP 200)
//  2. the Stable Audio set in sounds/crew/sfx is complete; left out on purpose: waterstep_15, laserhit_* (RTS sends them)
//  3. groups / loops / namedEvents / monsterVoices refer to existing sounds; the beam loop is a file loop (WAV)
//  4. every monster event (EV) has a voice in every size class; the old borrowed monster sounds are not used any more
//  5. the size class of every monster type (data/defense.json, data/hunter.json) - the rule of ArenaAudio #monsterSize
// Open dev/sounds-test.html through the local server (port 8090). Last line: ALL OK.
import { DEFENSE_AUDIO } from '../src/config.js';
import { EV } from '../src/sim/events.js';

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
const ROOT = new URL('../', import.meta.url);
const loadJson = async (path) => (await fetch(new URL(path, ROOT))).json();
const status = async (url) => { try { return (await fetch(url, { cache: 'no-store' })).status; } catch { return 0; } };

// the cut sets of docs/blocks/C116.md: set -> [folder, count]
const SETS = {
  roar: ['monster', 5], attack: ['monster', 11], death: ['monster', 5], growl: ['monster', 5], hurt: ['monster', 18],
  emerge: ['monster', 9], small: ['monster', 19], bossstep: ['monster', 12], waterstep: ['water', 14], splash: ['water', 6],
};
const LASER = ['laser/laser_1.mp3', 'laser/laser_2_loop.wav', 'laser/laser_3.mp3', 'laser/laser_4.mp3'];
const LEFT_OUT = ['water/waterstep_15.mp3', 'monster/laserhit_1.mp3', 'laser/laserhit_1.mp3'];
const KINDS = ['emerge', 'roar', 'growl', 'attack', 'hurt', 'death', 'land', 'splash', 'pin', 'hold'];   // every size class needs these
const EVENTS = ['MONSTER_SPAWN', 'BOSS_SPAWN', 'MONSTER_WINDUP', 'MONSTER_ATTACK', 'HIT_MONSTER', 'MONSTER_KILLED', 'MONSTER_LEAP', 'MONSTER_LAND', 'MECH_PINNED'];

async function run() {
  const def = await loadJson('data/sounds.json');
  const all = { ...DEFENSE_AUDIO.sounds, ...def.sounds };   // data/sounds.json wins (as ArenaAudio #load)

  section('1. every file of every sound');
  const jobs = [];
  for (const [id, d] of Object.entries(all)) {
    if (d.synth) continue;
    const base = new URL(d.root ?? def.root, ROOT);
    for (const f of d.files ?? []) jobs.push(status(new URL(f, base)).then((s) => ({ id, f, s })));
  }
  const res = await Promise.all(jobs);
  const bad = res.filter((r) => r.s !== 200);
  check(bad.length === 0, `${res.length} files load`, bad.map((r) => `${r.id}: ${r.f} (${r.s})`).join(', '));

  section('2. Stable Audio set in sounds/crew/sfx');
  const want = [];
  for (const [set, [dir, n]] of Object.entries(SETS)) for (let i = 1; i <= n; i++) want.push(`${dir}/${set}_${i}.mp3`);
  want.push(...LASER);
  const crew = new URL('sounds/crew/sfx/', ROOT);
  const got = await Promise.all(want.map((f) => status(new URL(f, crew)).then((s) => ({ f, s }))));
  const missing = got.filter((r) => r.s !== 200).map((r) => r.f);
  check(missing.length === 0, `${want.length} built files present (tools/sfx/build-monster-sfx.ps1)`, missing.join(', '));
  const left = await Promise.all(LEFT_OUT.map((f) => status(new URL(f, crew)).then((s) => ({ f, s }))));
  check(left.every((r) => r.s === 404), 'waterstep_15 and laserhit_* are not built', left.filter((r) => r.s !== 404).map((r) => r.f).join(', '));
  const used = new Set();
  for (const d of Object.values(def.sounds)) if (d.root?.startsWith('sounds/crew/sfx/')) for (const f of d.files ?? []) used.add(d.root.slice('sounds/crew/sfx/'.length) + f);
  const unused = want.filter((f) => !used.has(f));
  check(unused.every((f) => f === 'laser/laser_4.mp3'), 'every built file is used (laser_4 = spare spin-up)', unused.join(', '));

  section('3. references');
  for (const [id, d] of Object.entries(def.sounds)) if (d.group) check(!!def.groups?.[d.group], `${id}: group "${d.group}" exists`);
  const g = def.groups?.monster;
  check(!!g && g.maxVoices >= g.minVoices && g.minVoices >= 1, 'groups.monster: 1 <= minVoices <= maxVoices', JSON.stringify(g));
  for (const [ch, id] of Object.entries(def.loops ?? {})) {
    if (ch === 'comment') continue;
    check(!!def.sounds[id], `loops.${ch} -> "${id}" exists`);
  }
  const beam = def.sounds[def.loops?.laser ?? 'loop.laser'];
  check(!!beam && beam.loop === true && /\.wav$/.test(beam.files?.[0] ?? ''), 'the beam loop is a WAV file loop (MP3 would gap)');
  check(!!def.sounds['loop.laser.synth']?.synth?.loop, 'the old procedural hum is kept (loop.laser.synth) for a one-line return');
  check(def.sounds['laser.on']?.root === 'sounds/crew/sfx/laser/' && def.sounds['laser.off']?.root === 'sounds/crew/sfx/laser/', 'laser.on / laser.off are the new files');
  for (const [name, n] of Object.entries(def.namedEvents ?? {})) {
    if (name === 'comment') continue;
    if (n.play) check(!!all[n.play], `namedEvents.${name} -> "${n.play}" exists`);
  }
  check(!def.namedEvents?.MONSTER_LEAP && !def.namedEvents?.MONSTER_LAND, 'MONSTER_LEAP / LAND are not in namedEvents (ArenaAudio plays them, no double sound)');

  section('4. monster voices');
  const mv = def.monsterVoices;
  check(!!mv && Array.isArray(mv.sizes) && mv.sizes.length > 0, 'monsterVoices.sizes');
  for (const e of EVENTS) check(typeof EV[e] === 'number', `EV.${e} exists`);
  const ids = mv.sizes.map((s) => s.id);
  for (const k of ['heavyMinSize', 'bossMinSize', 'roarFromSize', 'splashFromSize']) check(ids.includes(mv[k]), `${k} "${mv[k]}" is a size`);
  let lastMax = -Infinity;
  mv.sizes.forEach((s, i) => {
    const max = Number.isFinite(s.maxHeight) ? s.maxHeight : Infinity;
    check(max > lastMax && (i === mv.sizes.length - 1 || Number.isFinite(s.maxHeight)), `size ${s.id}: maxHeight grows (last open)`);
    lastMax = max;
    for (const kind of KINDS) {
      const own = s.sets?.[kind];
      const id = own === undefined ? mv.sets?.[kind] : typeof own === 'string' ? own : own?.sound;
      check(!!id && !!all[id], `size ${s.id}: ${kind} -> ${id}`);
    }
  });
  check(mv.sizes.some((s) => s.sets?.step), 'some size has a step voice (boss steps)');
  // (monster.death is reused on purpose: data/sounds.json redefines that id with the Stable Audio files)
  for (const id of ['monster.portal', 'monster.strike', 'monster.windup', 'boss.roar', 'boss.windup', 'monster.leap']) {
    const usedNow = Object.values(mv.sets).includes(id) || mv.sizes.some((s) => Object.values(s.sets ?? {}).some((o) => o === id || o?.sound === id));
    check(!usedNow, `old monster sound "${id}" not used by monsterVoices`);
  }
  check(!def.sounds['monster.leap'], 'monster.leap (borrowed mech swing) removed');
  const groupOk = (id) => !!def.sounds[id]?.group;
  const monsterIds = new Set([...Object.values(mv.sets), ...mv.sizes.flatMap((s) => Object.values(s.sets ?? {}).map((o) => (typeof o === 'string' ? o : o?.sound)))]);
  const ungrouped = [...monsterIds].filter((id) => id && !groupOk(id));
  check(ungrouped.length === 0, 'every monster voice is in a group (the cap holds)', ungrouped.join(', '));
  check(!def.sounds['water.splash']?.group, 'water.splash (mechs) stays outside the monster group');

  section('5. size class of every monster type (rule of ArenaAudio #monsterSize)');
  const sizeOf = (t) => {
    let k = mv.sizes.length - 1;
    for (let i = 0; i < mv.sizes.length; i++) if (t.height <= (mv.sizes[i].maxHeight ?? Infinity)) { k = i; break; }
    if (t.heavy && k < ids.indexOf(mv.heavyMinSize)) k = ids.indexOf(mv.heavyMinSize);
    if (t.boss && k < ids.indexOf(mv.bossMinSize)) k = ids.indexOf(mv.bossMinSize);
    return mv.sizes[k];
  };
  const counts = {};
  for (const file of ['data/defense.json', 'data/hunter.json']) {
    const data = await loadJson(file);
    const row = [];
    for (const [id, t] of Object.entries(data.monsters ?? {})) {
      if (id.startsWith('_') || !Number.isFinite(t.height)) continue;
      const s = sizeOf(t);
      counts[s.id] = (counts[s.id] ?? 0) + 1;
      row.push(`${id} ${t.height} m -> ${s.id} x${s.rate}`);
      if (t.boss) check(s.id === mv.bossMinSize, `${file}: boss ${id} -> ${mv.bossMinSize}`);
    }
    info(`${file}: ${row.join(', ')}`);
  }
  check((counts[ids[0]] ?? 0) > 0, `some monster type is "${ids[0]}" (the small set is used)`);
  info('Monster Hunter scales the height by the wave (monster.height): its class can move up during a hunt');

  log(failures ? `\n<span class="bad">${failures} FAILED</span>` : '\n<span class="ok">ALL OK</span>');
}

run().catch((err) => { failures++; log(`<span class="bad">FAIL</span> ${err.stack ?? err}`); });
