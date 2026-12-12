// STEEL MEN: Crew - [C88] weapon -> effect models: data/rts/fxModels.json (copy of the RTS data/fxModels.json, block FX1)
// read against data/rts/stats.json (RTS weapons: splashRadius, projectileSize, projectileColor). Key = the RTS weapon id
// (rtsId). A simulation weapon finds its rtsId by:
//  - arm weapon of the workshop: id `w_<Set>` (LOADOUT_IDS.weaponPrefix, catalog.js) -> the first weapon of the RTS part
//    <Set>.arm (the one catalog.js derives the Crew weapon from),
//  - torso / legs slot weapon (C85): its own `rtsId` (auxWeapons.js prepareAuxWeapon),
//  - stock weapons of data/balance.json: WEAPON_FX.stockRtsIds (view alias),
//  - anything else (the bash of shield arms, the Defense turret gun, monsters): none -> today's look.
// Unlike the RTS WeaponFxMap (it guesses the weapon from a shot signature) Crew knows the weapon, so no signatures.
// Visual only. Pure data after load (no three.js).
import { WEAPON_FX, LOADOUT_IDS, MODEL_ROOT_URL } from '../../config.js';

const SECTIONS = ['arm', 'torso', 'legs'];

/** '#rrggbb' -> 0xrrggbb, else -1 */
export function parseColor(s) {
  if (typeof s !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(s)) return -1;
  return parseInt(s.slice(1), 16);
}

/** Impact size class of a splash radius (RTS rule, WEAPON_FX.impactClassFrom) */
export function impactClass(splash) {
  const f = WEAPON_FX.impactClassFrom;
  return splash >= f.L ? 'L' : splash >= f.M ? 'M' : 'S';
}

export class WeaponFxMap {
  /**
   * @param {object} fxModels  parsed data/rts/fxModels.json
   * @param {object} stats     parsed data/rts/stats.json
   */
  constructor(fxModels, stats) {
    this.data = fxModels;
    this.files = new Map();       // model name -> path (relative to the project root)
    for (const kind of ['projectile', 'muzzle', 'impact']) {
      const dir = fxModels?.paths?.[kind] ?? '';
      for (const name of fxModels?.files?.[kind] ?? []) this.files.set(name, `${WEAPON_FX.modelsDir}${dir}${name}.glb`);
    }
    this.rts = new Map();         // RTS weapon id -> { splash, size, color, shape, range }
    this.armRts = new Map();      // Crew arm weapon id (w_<Set>) -> RTS weapon id
    this.usedRts = [];            // RTS weapon ids Crew uses (first weapon of every part arm / torso / legs), sorted
    this.#indexStats(stats);
    this.variants = new Map();    // RTS weapon id -> variant (null = not in fxModels.json)
    this.bySimWeapon = new WeakMap();   // simulation weapon object -> variant | null (cold path, once per object)
    this.unmapped = this.usedRts.filter((id) => !this.forRts(id));
    this.problems = [];           // families / models named by the data but missing in `files`
    for (const id of this.usedRts) {
      const v = this.forRts(id);
      if (!v) continue;
      for (const n of [v.projectile, v.muzzle, v.impact]) {
        if (n && !this.files.has(n)) this.problems.push(`${id}: model ${n} not in fxModels files`);
      }
    }
  }

  #indexStats(stats) {
    const used = new Set();
    const parts = stats?.parts ?? {};
    const d = stats?.defaults?.weapon ?? {};
    for (const set of Object.keys(parts)) {
      for (const section of SECTIONS) {
        const list = parts[set]?.[section]?.weapons;
        if (!Array.isArray(list)) continue;
        for (let i = 0; i < list.length; i++) {
          const w = list[i];
          if (!w?.id) continue;
          if (!this.rts.has(w.id)) {
            this.rts.set(w.id, {
              splash: num(w.splashRadius, num(d.splashRadius, 0)),
              size: num(w.projectileSize, 0),
              color: parseColor(w.projectileColor),
              shape: w.projectileShape ?? '',
              range: num(w.range, num(d.range, 0)),
            });
          }
          if (i === 0) {
            used.add(w.id);
            if (section === 'arm') this.armRts.set(`${LOADOUT_IDS.weaponPrefix}${set}`, w.id);
          }
        }
      }
    }
    this.usedRts = [...used].sort();
  }

  /** Variant of an RTS weapon id, or null (unknown to fxModels.json). Cached. */
  forRts(rtsId) {
    if (!rtsId) return null;
    let v = this.variants.get(rtsId);
    if (v === undefined) {
      v = this.#build(rtsId);
      this.variants.set(rtsId, v);
    }
    return v;
  }

  /** RTS weapon id of a simulation weapon (arm or slot weapon object), or null */
  rtsIdOf(w) {
    if (!w) return null;
    if (typeof w.rtsId === 'string') return w.rtsId;
    return this.armRts.get(w.id) ?? WEAPON_FX.stockRtsIds?.[w.id] ?? null;
  }

  /** Variant of a simulation weapon (arm.weapon / def.aux[k]), or null (today's look). Cached per weapon object. */
  forWeapon(w) {
    if (!w || typeof w !== 'object') return null;
    let v = this.bySimWeapon.get(w);
    if (v === undefined) {
      v = this.forRts(this.rtsIdOf(w));
      this.bySimWeapon.set(w, v);
    }
    return v;
  }

  #build(id) {
    const entry = this.data?.weapons?.[id];
    if (!entry) return null;
    const fam = this.data.families?.[entry.family] ?? {};
    const pick = (k) => (entry[k] !== undefined ? entry[k] : fam[k]);
    const w = this.rts.get(id) ?? { splash: 0, size: 0, color: -1, shape: '', range: 0 };
    const impactBase = pick('impact') ?? null;
    const wobble = pick('wobble');
    const colorOverride = parseColor(pick('color'));
    const size = (w.size > 0 ? w.size : num(pick('fallbackSize'), WEAPON_FX.defaultSize));
    const impactScale = num(pick('impactScale'), 0);
    return {
      id,
      family: entry.family,
      projectile: pick('projectile') ?? null,
      muzzle: pick('muzzle') ?? null,
      impact: this.#impactName(impactBase, w.splash),
      impactRadius: impactScale > 0 ? impactScale : w.splash > 0 ? w.splash : WEAPON_FX.defaultImpactRadius,
      muzzleFixed: num(pick('muzzleScale'), 0),   // > 0: fixed flash scale (beams, flame, EMP)
      color: colorOverride >= 0 ? colorOverride : w.color,   // -1 = the model's own colour
      trailColor: parseColor(pick('trailColor')),
      size,
      beamWidth: num(pick('beamWidth'), 1),
      wobbleHz: Array.isArray(wobble) ? num(wobble[0], 0) : 0,
      wobbleAmp: Array.isArray(wobble) ? num(wobble[1], 0) : 0,
      splash: w.splash,
      range: w.range,
    };
  }

  /** Full impact model name: a base `Impact_X` gets the class of the splash (nearest existing class), a full name stays */
  #impactName(base, splash) {
    if (!base) return null;
    if (/_[SML]$/.test(base)) return base;
    const order = WEAPON_FX.impactClassOrder[impactClass(splash)] ?? ['S', 'M', 'L'];
    for (const c of order) if (this.files.has(`${base}_${c}`)) return `${base}_${c}`;
    return null;
  }

  /** Every model of the data: [{ name, path }] (FxLibrary.load) */
  modelList() {
    const out = [];
    for (const [name, path] of this.files) out.push({ name, path });
    return out;
  }
}

function num(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

let job = null;

/** Shared load of fxModels.json + stats.json -> WeaponFxMap (one per game; a failed load is forgotten) */
export function loadWeaponFxMap(rootUrl = MODEL_ROOT_URL) {
  if (job) return job;
  const get = async (path) => {
    const res = await fetch(new URL(path, rootUrl));
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  };
  const run = Promise.all([get(WEAPON_FX.dataPath), get(WEAPON_FX.statsPath)])
    .then(([fx, stats]) => new WeaponFxMap(fx, stats));
  job = run;
  run.catch(() => { if (job === run) job = null; });
  return run;
}
