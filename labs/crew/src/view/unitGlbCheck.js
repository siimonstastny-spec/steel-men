// STEEL MEN: Crew - checks of the campaign vehicle / aircraft GLBs (block C102) shared by dev/campaign-vehicles-test.js
// and dev/campaign-aircraft-test.js (not used by the game). For every type of balance.vehicles / aircraft: its body names a
// GLB of the RTS manifest (data/rts/glbModels.json) for the base race and every races.<race>, the file is synced
// (models/rts/units, tools/sync-manifest.json), loads and prepares, has the clips and sockets the views drive, and the
// simulation's body matches the GLB (manifest footprint / height, and a measurement of the prepared LOD0 template in its
// rest pose, glow left out) within BODY_TOLERANCE GLB units. Then a view (VehiclesView / AircraftView) over a simulation
// with every type draws every unit as a GLB, and no request goes to the old models/rts/vehicles or models/rts/aircraft.
import * as THREE from 'three';
import { UNIT_GLB } from '../config.js';
import { loadUnitManifest, unitGlbEntry, UnitGlbAssets, UnitGlbModel } from './unitGlb.js';

export const BODY_TOLERANCE = 0.15;   // GLB units (the manifest rounds and counts emblems; the measurement here does too)
export const MUZZLE_TOLERANCE = 0.6;  // GLB units: body muzzle vs the weapon's socket (missile cars: the launch rack centre)
const OLD_DIRS = ['/models/rts/vehicles/', '/models/rts/aircraft/'];
/** Query marker of a test's own "the old file is gone" probe: ignored by the request check. Not initiatorType 'fetch':
 *  three 0.160 FileLoader (GLTFLoader) loads with fetch too, so that would hide the views' own requests. */
export const OLD_FILE_PROBE = 'c102probe';
const SETTLE_MS = 30000;
const POLL_MS = 50;

const races = (body) => [body.race, ...Object.keys(body.races ?? {})];

/** The body of `race` the way the simulation merges it (vehicles.js vehicleBody / aircraft.js aircraftBody) */
function bodyOf(body, race) {
  const r = race === body.race ? null : body.races?.[race];
  if (!r) return body;
  return { ...body, hull: r.hull ?? body.hull, turret: r.turret !== undefined ? r.turret : body.turret,
    muzzle: r.muzzle !== undefined ? r.muzzle : body.muzzle, engines: r.engines ?? body.engines };
}

/** Outer extents of a body in GLB units: width, length, top (the manifest's fp[0], fp[1], height) */
function extents(b, air) {
  const h = b.hull;
  let w = h.hw, z0 = h.z0, z1 = h.z1, top = air ? h.y1 : h.h;
  const t = b.turret;
  if (t) { w = Math.max(w, t.hw); z0 = Math.min(z0, t.pivotZ + t.z0); z1 = Math.max(z1, t.pivotZ + t.z1); top = Math.max(top, t.y1); }
  return { width: 2 * w, length: z1 - z0, top };
}

const underTurret = (o) => { for (let p = o; p; p = p.parent) if (p.name === 'turret') return true; return false; };

/** LOD0 boxes of a prepared template in its rest pose (glow left out): hull (not under the turret) and turret */
function measure(tpl) {
  const hull = new THREE.Box3();
  const turret = new THREE.Box3();
  const box = new THREE.Box3();
  tpl.scene.updateMatrixWorld(true);
  tpl.scene.traverse((o) => {
    if (!o.isMesh || (o.userData.glbLod ?? 0) !== 0 || o.userData.glbRole === 'glow') return;
    box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    (underTurret(o) ? turret : hull).union(box);
  });
  const node = tpl.scene.getObjectByName('turret');
  const pivot = new THREE.Vector3();
  if (node) node.getWorldPosition(pivot);
  return { hull, turret, pivot: node ? pivot : null };
}

const off = (a, b, tol = BODY_TOLERANCE) => Math.abs(a - b) > tol;
const fmt = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));

/** Clips a type needs (the views drive them) */
function requiredClips(air, t) {
  const out = air ? ['idle', 'fly', 'burn', 'crash', 'hit'] : ['idle', 'move', 'destroy', 'hit'];
  if (!air && t.hover) out.push('hover');
  if (air && (t.weapons ?? []).some((w) => w.type === 'bomb')) out.push('bay_open', 'bomb_drop', 'bay_close');
  return out;
}

/**
 * Data + file + template checks of every type of one section (balance.vehicles or balance.aircraft).
 * @param {{ air: boolean, section: object, syncManifest: object, rootUrl: string, check: Function, info: Function }} o
 */
export async function checkUnitGlbs({ air, section, syncManifest, rootUrl, check, info }) {
  const manifest = await loadUnitManifest(rootUrl);
  check(!!manifest?.units, `${UNIT_GLB.manifest} loads`);
  if (!manifest) return;
  const synced = new Set((syncManifest.items ?? []).map((it) => String(it.to ?? '')));
  const assets = new UnitGlbAssets(rootUrl);
  const files = new Set();
  try {
    for (const [id, t] of Object.entries(section.types)) {
      const body = section.bodies[t.body];
      if (!body) { check(false, `${id}: body ${t.body}`); continue; }
      check(typeof body.model === 'string' && typeof body.race === 'string', `${id}: body ${t.body} names a GLB (model ${body.model}, race ${body.race})`);
      for (const race of races(body)) {
        const label = `${id} ${race}`;
        const entry = manifest.units?.[body.model]?.[race] ?? null;
        if (!check(!!entry, `${label}: manifest units.${body.model}.${race}`)) continue;
        check(unitGlbEntry(manifest, body.model, race) === entry, `${label}: the view picks ${entry.file}`);
        const path = `${UNIT_GLB.dir}${entry.file}`;
        if (!files.has(path)) {
          files.add(path);
          const head = await fetch(new URL(path, rootUrl), { method: 'HEAD' });
          check(head.ok, `${entry.file} is synced (${path})`);
          check(synced.has(path), `${entry.file} is an item of the sync manifest`);
        }
        // body vs manifest (footprint width x length, height = top)
        const b = bodyOf(body, race);
        const e = extents(b, air);
        check(!off(e.width, entry.fp[0]) && !off(e.length, entry.fp[1]) && !off(e.top, entry.height),
          `${label}: body extents = manifest`, `w ${fmt(e.width)}/${fmt(entry.fp[0])} l ${fmt(e.length)}/${fmt(entry.fp[1])} h ${fmt(e.top)}/${fmt(entry.height)}`);
        const tpl = await assets.template(entry);
        if (!check(!!tpl, `${entry.file} loads and prepares`)) continue;
        // body vs the template measured here (what the player sees and shoots at)
        const m = measure(tpl);
        // [C133] an aircraft has no turret in the simulation: its hull is the whole GLB (the RTS JetBomberHeavyMars has a turret node)
        if (air && !m.turret.isEmpty()) m.hull.union(m.turret);
        const h = b.hull;
        const hw = Math.max(-m.hull.min.x, m.hull.max.x);
        const hullOk = air
          ? !off(h.hw, hw) && !off(h.z0, m.hull.min.z) && !off(h.z1, m.hull.max.z) && !off(h.y0, m.hull.min.y) && !off(h.y1, m.hull.max.y)
          : !off(h.hw, hw) && !off(h.z0, m.hull.min.z) && !off(h.z1, m.hull.max.z) && !off(h.h, m.hull.max.y);
        check(hullOk, `${label}: hull = measured GLB`, `hw ${fmt(h.hw)}/${fmt(hw)} z ${fmt(h.z0)}..${fmt(h.z1)}/${fmt(m.hull.min.z)}..${fmt(m.hull.max.z)} y ${fmt(air ? h.y0 : 0)}..${fmt(air ? h.y1 : h.h)}/${fmt(m.hull.min.y)}..${fmt(m.hull.max.y)}`);
        if (!air) {
          check(!!b.turret === !!m.pivot, `${label}: turret in the body <=> turret node in the GLB`);
          if (b.turret && m.pivot) {
            const u = b.turret;
            const thw = Math.max(-m.turret.min.x, m.turret.max.x);
            check(!off(u.pivotZ, m.pivot.z) && !off(u.y0, m.turret.min.y) && !off(u.y1, m.turret.max.y) && !off(u.hw, thw)
              && !off(u.z0, m.turret.min.z - m.pivot.z) && !off(u.z1, m.turret.max.z - m.pivot.z), `${label}: turret = measured GLB`,
              `pivot ${fmt(u.pivotZ)}/${fmt(m.pivot.z)} y ${fmt(u.y0)}..${fmt(u.y1)}/${fmt(m.turret.min.y)}..${fmt(m.turret.max.y)}`);
          }
        }
        // clips, sockets, fire clips (through a model instance: the view's own resolution)
        const missing = requiredClips(air, t).filter((c) => !tpl.clips.has(c));
        check(missing.length === 0, `${label}: clips`, missing.length ? `missing ${missing.join(', ')}` : [...tpl.clips.keys()].join(', '));
        const model = new UnitGlbModel(tpl, assets, { teamColor: 0xffffff, air });
        try {
          (t.weapons ?? []).forEach((w, k) => {
            if (w.type === 'bomb') {
              const bombs = Array.from({ length: w.burst ?? 1 }, (_, i) => `bomb_${i + 1}`).filter((s) => !model.sockets.has(s));
              check(bombs.length === 0, `${label}: bomb sockets bomb_1..${w.burst}`, bombs.join(', '));
              return;
            }
            const sock = model.socketOf(UNIT_GLB.weaponSockets[k > 0 ? 1 : 0]);
            check(!!sock, `${label}: weapon ${k} (${w.id}) has a muzzle socket`, sock?.name ?? '');
            model.fire(k, w.type === 'missile');
            const clip = model.fireClips[w.type === 'missile' ? 2 : k > 0 ? 1 : 0];
            check(!!clip, `${label}: weapon ${k} plays a fire clip`, clip || 'none');
            if (!air && k === 0 && sock && b.muzzle && m.pivot) {
              tpl.scene.updateMatrixWorld(true);
              const p = new THREE.Vector3();
              tpl.scene.getObjectByName(sock.name)?.getWorldPosition(p);
              check(!off(b.muzzle.y, p.y, MUZZLE_TOLERANCE) && !off(b.muzzle.fwd, p.z - m.pivot.z, MUZZLE_TOLERANCE),
                `${label}: muzzle = socket ${sock.name}`, `y ${fmt(b.muzzle.y)}/${fmt(p.y)} fwd ${fmt(b.muzzle.fwd)}/${fmt(p.z - m.pivot.z)}`);
            }
          });
          if (air) {
            const exhaust = [...model.sockets.keys()].filter((s) => s.startsWith('fx_exhaust_'));
            check(exhaust.length === (b.engines ?? []).length, `${label}: engines = fx_exhaust sockets`, `${(b.engines ?? []).length}/${exhaust.length}`);
          }
        } finally { model.dispose(); }
      }
    }
    info(`${files.size} GLB files of ${Object.keys(section.types).length} types checked`);
  } finally { assets.dispose(); }
}

/**
 * A view (VehiclesView / AircraftView) over `sim`: every unit of the view gets a GLB model (not the fallback boxes), one
 * update / LOD / event round runs, dispose() frees it; no request went to the old model folders.
 */
export async function checkViewModels({ view, label, check, camera }) {
  const t0 = performance.now();
  while (view.items.some((it) => !it.settled) && performance.now() - t0 < SETTLE_MS) await new Promise((r) => setTimeout(r, POLL_MS));
  check(view.items.every((it) => it.settled), `${label}: every model settled`);
  const boxes = view.items.filter((it) => !it.model).map((it) => it.v.def.id);
  check(view.items.length > 0 && boxes.length === 0, `${label}: every unit drawn as a GLB (${view.items.length})`, boxes.join(', '));
  let err = null;
  try {
    camera.position.set(0, 10, 0);
    camera.updateMatrixWorld();
    view.update(1 / 30, 1, false, camera);
    view.update(1 / 30, 1, false, camera);
  } catch (e) { err = e; }
  check(!err, `${label}: update with clips / LOD runs`, err ? String(err) : '');
  const levels = view.items.map((it) => it.model?.lodLevel ?? -1);
  check(levels.every((l) => l >= 0 && l <= 2), `${label}: LOD levels picked`, levels.join(','));
  const old = performance.getEntriesByType('resource').filter((r) => !r.name.includes(OLD_FILE_PROBE) && OLD_DIRS.some((d) => r.name.includes(d))).map((r) => r.name);
  check(old.length === 0, `${label}: no request to models/rts/vehicles or models/rts/aircraft`, old.join(', '));
  view.dispose();
  check(view.items.length === 0 && view.assets.ready.size === 0, `${label}: dispose frees the models and templates`);
}
