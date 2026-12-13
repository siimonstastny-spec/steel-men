// STEEL MEN: Crew - checks of block C62 (V2 mech parts): the V2 catalog (data/models-v2.json) against the RTS Crew export
// (models/rts/mech-v2/index.json + the 121 GLB files, headers only), every workshop part of data/rts/stats.json per faction ->
// a V2 file or a conscious Basic (null in the data), joint maps / bones of every faction, mesh extras 'node' known, team
// materials by glTF extras (runtimeColor), arm files on the side they are mounted, pivot nodes vs data; the pure model key;
// then builds the Basic V2 mech + one variant mech of each faction through ModelLibrary and binds the RTS skeleton.
// Open dev/models-v2-test.html through the local server (port 8090).
import * as THREE from 'three';
import { MODEL_ROOT_URL, MODEL_TEAM_PAINT } from '../src/config.js';
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';
import { V2_NODES, PIVOT_TOLERANCE, resolveV2Parts, v2PartOptions } from '../src/view/assets/MechV2.js';
import { mechModelKey, parseMechModelKey, modelPartsOfEntry, modelPartsFor, weaponArmPart } from '../src/view/assets/mechModelKey.js';
import { loadoutToMech } from '../src/loadout/convert.js';
import { COCKPIT_ARMS } from '../src/config/cockpit.js';
import { eyeLocal } from '../src/view/cockpit/AnimArms.js';
import { loadAnimLibrary } from '../src/anim/AnimLibrary.js';
import { resetToRest } from '../src/anim/rest.js';
import { createArmInput } from '../src/anim/armPhase.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { partsFor, startKit } from '../src/loadout/catalog.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">    ${s}</span>`);
const section = (title) => log(`\n<b>${title}</b>`);
const fetchJson = async (path) => {
  const r = await fetch(new URL(path, MODEL_ROOT_URL));
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
};
const JOINTS = ['pelvis', 'waist', 'hip', 'knee', 'ankle', 'shoulder', 'elbow', 'wrist'];
const SLOTS = ['legs', 'torso', 'armL', 'armR'];
const SECTIONS = ['legs', 'torso', 'arm'];

/** JSON chunk of a GLB, reading only the first bytes of the file (the stream is cancelled after the chunk) */
async function glbJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const reader = res.body.getReader();
  let buf = new Uint8Array(0);
  let need = 20;
  while (buf.length < need) {
    const { value, done } = await reader.read();
    if (done) break;
    const next = new Uint8Array(buf.length + value.length);
    next.set(buf); next.set(value, buf.length);
    buf = next;
    if (need === 20 && buf.length >= 20) {
      const dv = new DataView(buf.buffer);
      if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB (magic)');
      need = 20 + dv.getUint32(12, true);
    }
  }
  reader.cancel().catch(() => {});
  if (buf.length < need) throw new Error('truncated');
  return JSON.parse(new TextDecoder().decode(buf.subarray(20, need)));
}

/** Centre x of the meshes of a glTF JSON (accessor bounds, node translation / scale; the V2 nodes are not rotated) */
function meshCentreX(j) {
  let lo = Infinity, hi = -Infinity;
  for (const n of j.nodes ?? []) {
    if (n.mesh === undefined) continue;
    const t = n.translation?.[0] ?? 0, s = n.scale?.[0] ?? 1;
    for (const p of j.meshes[n.mesh].primitives) {
      const a = j.accessors[p.attributes.POSITION];
      const x0 = a.min[0] * s + t, x1 = a.max[0] * s + t;
      lo = Math.min(lo, x0, x1); hi = Math.max(hi, x0, x1);
    }
  }
  return (lo + hi) / 2;
}

const EYE_MAX_BLOCKED = 3;   // rays of the eye check that may hit the own torso's front (a torso cannon in view)

/**
 * Eye check of dev/anim-lab.js (C58): rays of the cockpit camera from the eye against the own torso meshes, the head
 * (model.head) and visor / glass materials skipped. Returns { free, inside, total, names }.
 */
function eyeCheck(model, eyeLocalPos) {
  const C = COCKPIT_ARMS.anim.eyeCheck;
  model.root.updateMatrixWorld(true);
  const skip = new Set();
  model.head?.traverse((o) => skip.add(o));
  const meshes = [];
  for (const c of model.torsoLean.children) {
    if (c === model.armL || c === model.armR) continue;
    c.traverse((o) => { if (o.isMesh && !skip.has(o) && !C.skipMaterial.test(o.material?.name ?? '')) meshes.push(o); });
  }
  const sides = meshes.map((m) => m.material.side);
  for (const m of meshes) m.material.side = THREE.DoubleSide;
  const eye = eyeLocalPos.clone().applyMatrix4(model.torsoLean.matrixWorld);
  const q = model.torsoLean.getWorldQuaternion(new THREE.Quaternion());
  const tanV = Math.tan((C.fovDeg * Math.PI / 180) / 2), tanW = tanV * C.aspect;
  const ray = new THREE.Raycaster();
  let front = 0, inside = 0;
  const names = new Set();
  for (let j = 0; j < C.rows; j++) {
    for (let i = 0; i < C.cols; i++) {
      const dir = new THREE.Vector3((2 * i / (C.cols - 1) - 1) * tanW, (2 * j / (C.rows - 1) - 1) * tanV, -1).normalize().applyQuaternion(q);
      ray.set(eye, dir);
      const hit = ray.intersectObjects(meshes, false)[0];
      if (!hit) continue;
      names.add(hit.object.name);
      if (hit.face.normal.clone().transformDirection(hit.object.matrixWorld).dot(dir) > 0) inside++; else front++;
    }
  }
  meshes.forEach((m, k) => { m.material.side = sides[k]; });
  const total = C.rows * C.cols;
  return { free: total - front - inside, inside, total, names: [...names].join(', ') };
}

async function main() {
  const [models, v2, index, data] = await Promise.all([fetchJson('data/models.json'), fetchJson('data/models-v2.json'),
    fetchJson('models/rts/mech-v2/index.json'), loadLoadoutData()]);
  const catalog = data.catalog;

  // ---- model key ----------------------------------------------------------------------------------------------------
  section('model key (src/view/assets/mechModelKey.js)');
  check(mechModelKey('mars', null) === 'mars', 'no parts = the type');
  check(mechModelKey('mars', { legs: 'Basic.legs', torso: 'Basic.torso', armL: 'Basic.arm', armR: null }) === 'mars', 'all Basic = the type');
  const k = mechModelKey('mars', { legs: 'Armor.legs', torso: 'Basic.torso', armL: 'GattlingGun.arm', armR: 'Shield.arm' });
  check(k === 'mars|Armor.legs||GattlingGun.arm|Shield.arm', 'key of a loadout', k);
  const pk = parseMechModelKey(k);
  check(pk.type === 'mars' && pk.parts.legs === 'Armor.legs' && pk.parts.torso === null && pk.parts.armR === 'Shield.arm', 'parse round trip');
  check(modelPartsOfEntry({ modelLoadout: { legs: 'Armor.legs' } })?.legs === 'Armor.legs', 'balance entry modelLoadout = parts');
  check(modelPartsOfEntry({ weapons: ['autocannon', 'cannon'] }) === null && modelPartsOfEntry(undefined) === null, 'entry without loadout = no parts');
  const byW = modelPartsFor(null, 'rapid', null);
  check(byW.armL === '@rapid' && byW.armR === null && byW.legs === null, 'no loadout: arms per weapon type');
  check(modelPartsFor({ armL: 'Shield.arm' }, 'rapid', 'melee').armL === 'Shield.arm', 'loadout parts win over weapon types');
  // the loadout code writes them (src/loadout/convert.js), the views read them from the match balance
  const kit = startKit(catalog, 'venus')?.loadout;
  const conv = kit ? loadoutToMech(catalog, kit) : null;
  check(!!conv?.mech.modelLoadout && conv.mech.modelLoadout.torso === kit.torso, 'loadoutToMech writes modelLoadout', conv ? '' : 'no start kit');
  check(weaponArmPart('rapid') === '@rapid' && weaponArmPart(null) === null, 'weapon-type arm part');

  // ---- catalog vs index ---------------------------------------------------------------------------------------------
  section('V2 catalog vs the RTS export index (models/rts/mech-v2/index.json)');
  const indexFiles = new Set();
  for (const [f, e] of Object.entries(index.factions ?? {})) {
    for (const file of Object.values(e.base ?? {})) indexFiles.add(file);
    for (const p of e.parts ?? []) for (const file of Object.values(p.files ?? {})) indexFiles.add(file);
    check(!!v2.factions?.[f], `faction ${f} of the index is in data/models-v2.json`);
  }
  check(indexFiles.size > 0, `index lists ${indexFiles.size} files`, index.lod ? 'after LOD' : 'before LOD');
  const mapped = new Map();   // file -> 'faction slot/part'
  for (const [f, fac] of Object.entries(v2.factions ?? {})) {
    for (const s of SLOTS) mapped.set(fac.base?.[s], `${f} base.${s}`);
    for (const [id, entry] of Object.entries(fac.parts ?? {})) {
      if (typeof entry === 'string') mapped.set(entry, `${f} ${id}`);
      else if (entry) for (const [s, file] of Object.entries(entry)) mapped.set(file, `${f} ${id}.${s}`);
    }
  }
  const notInIndex = [...mapped.keys()].filter((file) => !indexFiles.has(file));
  check(notInIndex.length === 0, 'every file of the V2 catalog is in the index', notInIndex.join(', '));
  const unused = [...indexFiles].filter((file) => !mapped.has(file));
  check(unused.length === 0, 'every file of the index is used by the V2 catalog', unused.join(', '));

  // ---- workshop parts -> V2 files -----------------------------------------------------------------------------------
  section('workshop parts (data/rts/stats.json via the loadout catalog) -> V2 file or conscious Basic');
  for (const letter of catalog.factionIds) {
    const typeId = Object.keys(models.mechTypes).find((id) => models.mechTypes[id].race === letter);
    const facId = models.mechTypes[typeId]?.v2;
    const fac = v2.factions?.[facId];
    check(!!fac, `faction ${letter}: model type ${typeId} -> V2 ${facId}`);
    if (!fac) continue;
    if (catalog.factions[letter].model !== typeId) {
      info(`faction ${letter} is drawn as "${catalog.factions[letter].model}" by data/loadout.json (V2 type "${typeId}" exists: change factions.${letter}.model)`);
    }
    for (const sec of SECTIONS) {
      const missing = [];
      let n = 0;
      for (const p of partsFor(catalog, letter, sec)) {
        n++;
        if (p.set === 'Basic') continue;
        if (!Object.hasOwn(fac.parts ?? {}, p.id)) missing.push(p.id);
      }
      check(missing.length === 0, `${letter} ${sec}: ${n} parts have a V2 file (or null = Basic)`, missing.length ? `missing: ${missing.join(', ')}` : '');
    }
    const extra = Object.keys(fac.parts ?? {}).filter((id) => !catalog.parts[id]);
    check(extra.length === 0, `${letter}: every mapped part id exists in stats.json`, extra.join(', '));
    const wa = Object.entries(fac.weaponArms ?? {}).filter(([, id]) => !fac.parts?.[id]);
    check(wa.length === 0, `${letter}: weaponArms point at mapped arm parts`, wa.map(([t]) => t).join(', '));
  }
  const r1 = resolveV2Parts(v2, 'mars', { legs: 'Nope.legs', torso: 'Armor.legs', armL: '@rapid', armR: null });
  check(r1.parts.legs.fallback && r1.parts.legs.basic && r1.warnings.length >= 2, 'unknown / wrong-section part -> Basic with a warning');
  check(r1.files.armL === v2.factions.mars.parts['GattlingGun.arm'].armL && !r1.parts.armL.basic, '@rapid -> the faction\'s rapid arm');
  check(r1.parts.armR.basic && !r1.parts.armR.fallback, 'empty slot = Basic (no fallback)');

  // ---- joints / bones -----------------------------------------------------------------------------------------------
  section('joint maps (data/models-v2.json joints, bones)');
  const groups = [V2_NODES.pelvis, V2_NODES.torso];
  for (const sd of ['L', 'R']) for (const seg of ['Thigh', 'Shin', 'Foot', 'Upper', 'Fore', 'Fist']) groups.push(V2_NODES.sided(sd, seg));
  const missingBones = groups.filter((g) => typeof v2.bones?.[g] !== 'string');
  check(missingBones.length === 0, `bones name a skeleton node for all ${groups.length} joint groups`, missingBones.join(', '));
  for (const [f, fac] of Object.entries(v2.factions ?? {})) {
    const bad = JOINTS.filter((jn) => !(Array.isArray(fac.joints?.[jn]?.at) && fac.joints[jn].at.length === 3 && fac.joints[jn].at.every(Number.isFinite)));
    check(bad.length === 0, `${f}: every joint has a pivot`, bad.join(', '));
    check(Array.isArray(fac.eye?.at) && fac.eye.at.length === 3, `${f}: cockpit eye in the data`);
    check(fac.modelHeight > 0 && typeof fac.head?.pattern === 'string', `${f}: modelHeight (one scale per faction) and head.pattern in the data`);
  }

  // ---- GLB headers: node extras, team materials, sides, pivots ------------------------------------------------------
  section(`GLB headers of all ${indexFiles.size} files (node extras, team materials by extras, arm sides, pivot nodes)`);
  const segs = v2.segments ?? {};
  const facOf = (file) => file.slice(0, file.indexOf('/'));
  const slotOf = new Map();   // file -> 'armL' | 'armR' | 'legs' | 'torso'
  for (const fac of Object.values(v2.factions ?? {})) {
    for (const s of SLOTS) slotOf.set(fac.base[s], s);
    for (const [id, entry] of Object.entries(fac.parts ?? {})) {
      if (typeof entry === 'string') slotOf.set(entry, id.endsWith('.legs') ? 'legs' : 'torso');
      else if (entry) for (const [s, file] of Object.entries(entry)) slotOf.set(file, s);
    }
  }
  let fileFails = 0;
  const noTeam = [];
  const shellTeamNames = new Set();
  const sideBad = [];
  const pivotBad = [];
  const unknownNodes = [];
  const files = [...indexFiles].sort();
  for (const file of files) {
    let j;
    try { j = await glbJson(new URL(`models/rts/mech-v2/${file}`, MODEL_ROOT_URL)); } catch (err) { fileFails++; check(false, `${file} readable`, String(err)); continue; }
    const fac = v2.factions[facOf(file)];
    const alias = fac?.segmentAlias ?? {};
    for (const n of j.nodes ?? []) {
      if (n.mesh === undefined) continue;
      const node = n.extras?.node;
      if (!node || !segs[alias[node] ?? node]) unknownNodes.push(`${file}:${n.name}(${node ?? '-'})`);
    }
    const team = (j.materials ?? []).filter((m) => m.extras?.runtimeColor === MODEL_TEAM_PAINT.tag);
    if (team.length === 0) noTeam.push(file);
    for (const m of j.materials ?? []) if (/team/i.test(m.name) && m.extras?.runtimeColor !== MODEL_TEAM_PAINT.tag) shellTeamNames.add(m.name.replace(/_[A-Z][A-Za-z]*(?:Torso|Legs|Arm)[A-Z]_V2.*$/, ''));
    const slot = slotOf.get(file);
    if (slot === 'armL' || slot === 'armR') {
      const cx = meshCentreX(j);
      if ((slot === 'armL') !== (cx > 0)) sideBad.push(`${file} as ${slot} (centre x ${cx.toFixed(2)})`);
    }
    for (const [jn, jd] of Object.entries(fac?.joints ?? {})) {
      for (const name of jd.nodes ?? []) {
        const n = (j.nodes ?? []).find((x) => x.name === name);
        if (!n) continue;
        const p = n.translation ?? [0, 0, 0];
        const d = Math.hypot(Math.abs(p[0]) - jd.at[0], p[1] - jd.at[1], p[2] - jd.at[2]);
        if (d > PIVOT_TOLERANCE) pivotBad.push(`${file}:${name} ${d.toFixed(2)} from ${jn}.at`);
      }
    }
  }
  check(fileFails === 0, `all ${files.length} GLB files exist and are GLB`);
  check(unknownNodes.length === 0, 'every mesh has a known extras.node (segments / segmentAlias)', unknownNodes.slice(0, 12).join(', '));
  check(noTeam.length === 0, 'every file has team materials (extras runtimeColor = team-palette)', noTeam.join(', '));
  if (shellTeamNames.size) info(`"team" in the name but NO extras (faction shell colour, not repainted): ${[...shellTeamNames].join(', ')}`);
  check(sideBad.length === 0, 'arm files sit on the side they are mounted (armL = model +x)', sideBad.join('; '));
  check(pivotBad.length === 0, `pivot nodes of the files match the data (<= ${PIVOT_TOLERANCE})`, pivotBad.slice(0, 8).join('; '));

  // ---- build + bind -------------------------------------------------------------------------------------------------
  section('build: Basic V2 + one variant mech per faction (ModelLibrary, MechV2, AnimLibrary binding)');
  const lib = new ModelLibrary();
  const anim = await loadAnimLibrary();
  check(!!anim, 'animation library loaded');
  const keys = [];
  for (const [typeId, def] of Object.entries(models.mechTypes)) {
    if (!def.v2) continue;
    keys.push(typeId);
    const opt = v2PartOptions(v2, def.v2);
    keys.push(mechModelKey(typeId, { legs: opt.legs[1], torso: opt.torso[1], armL: opt.arm[1], armR: opt.arm[2] }));
  }
  const types = await lib.loadMechs(keys);
  check(types.length === keys.length, `loaded ${types.length}/${keys.length} keys`, [...lib.failed].join(', '));
  check(lib.mechTypeIds().length === keys.length, 'the library knows only the requested keys');
  const box = new THREE.Box3();
  const _p = new THREE.Vector3();
  for (const key of keys) {
    const type = lib.getMechType(key);
    if (!type) { check(false, `${key} built`); continue; }
    const warn = type.v2?.warnings ?? [];
    check(warn.length === 0, `${key}: built without warnings`, warn.slice(0, 4).join('; '));
    const iy = type.info;
    check(iy.height > 0 && iy.hipY > 0 && iy.hipY < iy.shoulderY && iy.shoulderY < iy.height, `${key}: proportions`,
      `scale ${iy.scale.toFixed(3)} hip ${iy.hipY.toFixed(2)} shoulder ${iy.shoulderY.toFixed(2)} width ${iy.width.toFixed(2)} m`);
    const a = type.create(0x3a78c8);
    const b = type.create(0xc8302c);
    let teamMeshes = 0, differs = 0;
    const meshesB = [];
    b.root.traverse((o) => { if (o.isMesh) meshesB.push(o); });
    let i = 0;
    a.root.traverse((o) => {
      if (!o.isMesh) return;
      const mb = meshesB[i++];
      if (o.material?.userData?.runtimeColor === MODEL_TEAM_PAINT.tag) {
        teamMeshes++;
        if (mb && !o.material.color.equals(mb.material.color)) differs++;
      }
    });
    check(teamMeshes > 0 && differs === teamMeshes, `${key}: team paint by extras (${teamMeshes} meshes, colour per team)`);
    // [C62 QA] one scale per faction (data modelHeight), the head group (data head.pattern) and the cockpit eye outside the hull
    const basic = lib.getMechType(type.catalogType);
    check(!!basic && Math.abs(basic.scale - type.scale) < 1e-9, `${key}: scale of the faction (= its Basic mech)`, `${type.scale.toFixed(4)}`);
    check(!!a.head && a.head.children.length > 0, `${key}: head group (${a.head?.children.length ?? 0} meshes)`);
    const eye = eyeCheck(a, eyeLocal(type, COCKPIT_ARMS.anim.eyeFallback, new THREE.Vector3()));
    check(eye.inside === 0 && eye.free >= eye.total - EYE_MAX_BLOCKED, `${key}: eye check ${eye.free}/${eye.total} free, ${eye.inside} from inside`, eye.names);
    if (anim) {
      resetToRest(a.root);
      const animator = anim.createAnimator(a);
      const bnd = anim.bindingFor(a);
      check(bnd.unbound.length === 0, `${key}: every joint group bound`, bnd.unbound.join(', '));
      check(bnd.entries.legs.size >= 7 && bnd.entries.armL.size === 3 && bnd.entries.armR.size === 3,
        `${key}: skeleton pairs legs ${bnd.entries.legs.size}, armL ${bnd.entries.armL.size}, armR ${bnd.entries.armR.size}`);
      animator.setWeapons('rapid', 'melee');
      const inL = createArmInput(), inR = createArmInput();
      animator.update(0.5, 0, 0, inL, inR);
      a.root.updateMatrixWorld(true);
      box.setFromObject(a.root);
      const standMin = box.min.y;
      let nan = false;
      for (let f = 0; f < 60; f++) {
        animator.update(1 / 30, 6, 0, inL, inR);
        a.root.updateMatrixWorld(true);
        a.legL.getWorldPosition(_p);
        if (!Number.isFinite(_p.y)) nan = true;
      }
      box.setFromObject(a.root);
      check(!nan && Math.abs(standMin) < 1, `${key}: stand on the ground, walk without NaN`, `stand min y ${standMin.toFixed(2)} m, walk min y ${box.min.y.toFixed(2)} m`);
      animator.dispose();
    }
    a.dispose();
    b.dispose();
  }
  lib.dispose();

  // ---- a part file that fails -> Basic of that slot (review C62 vada 1) ---------------------------------------------
  section('a missing part file falls back to the Basic file of its slot');
  const broken = JSON.parse(JSON.stringify(v2));
  broken.factions.mars.parts['Armor.legs'] = 'mars/__missing__LegsY.glb';
  const lib2 = new ModelLibrary({ v2: broken });
  const bkey = mechModelKey('mars', { legs: 'Armor.legs' });
  const bt = await lib2.loadMech(bkey);
  check(!!bt && bt.v2.files.legs === broken.factions.mars.base.legs && bt.v2.parts.legs.fallback && bt.v2.parts.legs.basic,
    'the key loads with the Basic legs (fallback marked)', bt ? bt.v2.warnings.join('; ') : [...lib2.failed].join(', '));
  check(!lib2.failed.has(`mech:${bkey}`), 'the key is not failed');
  lib2.dispose();

  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
  window.steelMenCrewModelsV2Test = { failures };
}

main().catch((err) => { log(`<span class="bad">ERROR</span> ${err?.stack ?? err}`); });
