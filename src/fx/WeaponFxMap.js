// Steel Men – [FX1-W1] which weapon fired a shot, without touching Combat.js: an index of every weapon in stats.json by the
// signature Effects receives (projectile: speed + projectileSize + shape + colour; instant shot: colour + energy impact sound)
// → a "variant" = data/fxModels.json entry (family defaults + weapon overrides) resolved for that weapon's stats. Ambiguous
// signatures are decided by rules (pickProjectile / pickInstant, docs/notes/fx1-w1.md). An explicit weapon id (look.weapon /
// tracer `weapon`) wins. Built once when the data is there; lookups allocate nothing. Visual only, never the simulation.
// Maker variants (fusion weapons): made(variant, race letter) = the same models in the maker's colour (fxModels makerColors),
// cached on first use; unchanged for a race that owns the weapon natively (owners from stats.json races.*.exclusive).
import { VFX, WEAPON_FX } from '../config.js';

const NONE = -1;
const EMPTY = Object.freeze([]);
const SIZE_EPS = 1e-6;
const SIZE_CLASS = /_(S|M|L)$/;
const KINETIC_MELEE = Object.freeze(['Melee', 'MeleeHeavy']); // FX families of physical melee: no maker colour

// colour string ('#rrggbb') / number → integer (strings cached: no allocation after the first use of a colour)
const colorCache = new Map();
export function colorInt(c) {
  if (c === null || c === undefined || c === '') return NONE;
  if (typeof c === 'number') return c;
  if (typeof c !== 'string') return NONE;
  let v = colorCache.get(c);
  if (v === undefined) {
    v = typeof c === 'string' && c[0] === '#' ? parseInt(c.slice(1), 16) : NONE;
    if (!Number.isFinite(v)) v = NONE;
    colorCache.set(c, v);
  }
  return v;
}

const energyOf = (s) => (s.damage?.energy ?? 0) > (s.damage?.physical ?? 0);

export class WeaponFxMap {
  /** @param {object} data  data/fxModels.json */
  constructor(data) {
    this.data = data;
    this.available = new Set([...(data.files?.projectile ?? []), ...(data.files?.muzzle ?? []), ...(data.files?.impact ?? [])]);
    this.byId = new Map();          // weapon id -> variant[] (one per distinct stats object)
    this.bySpeed = new Map();       // projectileSpeed -> variant[]
    this.byColor = new Map();       // instant shot colour -> variant[]
    this.families = new Map();      // family -> fallback variant (no weapon)
    this.owners = new Map();        // weapon id -> race letters that own it natively ('' / missing = shared by all)
    this.makers = new Map();        // variant -> Map(race letter -> maker variant)
    this.unmapped = [];             // weapon ids missing in fxModels.json (got a family by rule)
    this.ambiguous = [];            // human-readable list of signatures shared by different families
    for (const fam of Object.keys(data.families ?? {})) this.families.set(fam, this.#variant(null, fam, null));
    this.built = false;
  }

  /** Indexes every weapon of stats.json (objects with id + damage + range anywhere in the tree, in file order) */
  build(stats) {
    if (this.built || !stats) return this;
    this.#collectOwners(stats);
    const seen = new Set();
    const walk = (node) => {
      if (Array.isArray(node)) { for (const n of node) walk(n); return; }
      if (!node || typeof node !== 'object') return;
      if (typeof node.id === 'string' && node.damage && typeof node.range === 'number' && !seen.has(node)) {
        seen.add(node);
        this.#add(node);
      }
      for (const k of Object.keys(node)) if (node[k] && typeof node[k] === 'object') walk(node[k]);
    };
    walk(stats);
    this.#collectAmbiguous();
    this.built = true;
    return this;
  }

  /** Fallback variant of a family ('Rocket', 'Laser', …) or null */
  family(name) {
    return this.families.get(name) ?? null;
  }

  /** Variants of a weapon id (several stats objects may share an id, e.g. tankCannon of the arm and of tankCannon) */
  variants(id) {
    return (id && this.byId.get(id)) || EMPTY;
  }

  /**
   * First variant of a weapon id, or the family fallback by rule for an id that is not in stats, or null.
   * maker (optional race letter): the maker variant, see made().
   */
  byWeapon(id, maker = null) {
    const list = this.variants(id);
    if (list.length) return this.made(list[0], maker);
    const def = this.data.weapons?.[id];
    return def ? this.family(def.family) : null;
  }

  /**
   * Variant `v` as built by the race `maker`: same models, the maker's colour for glow / flame / trail / energy hit.
   * A kinetic shot (no energy damage, not a flame or melee: bullet, shell, rocket, bomb) keeps the native colour of the
   * projectile and its trail (`kinetic`); only its muzzle flash and impact take the maker's colour (`fxColor`).
   * `v` itself (nothing changes) without a maker, without a maker colour, for a native owner of the weapon, for a shared or
   * unknown weapon and for a physical melee hit. Cached: allocates only the first time.
   */
  made(v, maker) {
    if (!v || !maker || v.maker) return v;
    // melee: glowing or kinetic by FX family, not by the dominant damage type (ionKatana is mostly physical but glows)
    if (!v.owners || v.owners.includes(maker) || KINETIC_MELEE.includes(v.family)) return v;
    const color = colorInt(this.data.makerColors?.[maker]);
    if (color === NONE) return v;
    let byMaker = this.makers.get(v);
    if (!byMaker) { byMaker = new Map(); this.makers.set(v, byMaker); }
    let m = byMaker.get(maker);
    if (!m) {
      const s = v.stats;
      const kinetic = !(s.damage?.energy > 0) && !s.cone && s.class !== 'melee';
      m = kinetic ? { ...v, maker, fxColor: color, kinetic }
        : { ...v, maker, fxColor: color, color, dataColor: color, trailColor: color };
      byMaker.set(maker, m);
    }
    return m;
  }

  /**
   * Variant of a travelling projectile. weaponId (optional, from look.weapon) narrows to that weapon's variants first.
   * Unknown signature → family by rule from the shape (missile → Rocket, bolt → Bolt, orb → Plasma, shell → Shell / Tracer).
   */
  pickProjectile(speed, size, shape, color, weaponId = null) {
    const ids = weaponId ? this.variants(weaponId) : EMPTY;
    const list = ids.length ? ids : (this.bySpeed.get(speed) ?? EMPTY);
    let best = null;
    let bestScore = -1;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      let score = 0;
      if (Math.abs(v.sigSize - size) < SIZE_EPS) score += 4;
      if (v.sigShape === shape) score += 2;
      if (v.sigColor === color) score += 1;
      if (score > bestScore) { best = v; bestScore = score; }
    }
    // a speed match needs the full signature (size + shape + colour); an explicit id accepts any of its variants
    if (best && (ids.length || bestScore === 7)) return best;
    return this.#projectileFamily(size, shape, speed);
  }

  /** Candidates of an instant shot by colour (shared array: read only), EMPTY when none */
  instantCandidates(color) {
    return this.byColor.get(color) ?? EMPTY;
  }

  /**
   * Picks the weapon of an instant shot among its colour candidates (lexicographic rules, no allocation):
   * 1. explicit weapon id; 2. energy impact sound = energy weapon; 3. a splash burst followed (burst = 1) → weapon with
   * splash, none followed (0) → without (−1 = not known yet); 4. shot ending in the air → air-only weapon (aaLaser) else
   * the others; 5. range: the shortest range × rangeSlack that covers the shot length, else the longest; 6. file order.
   * @returns variant (family fallback Laser / Tracer when there is no candidate)
   */
  pickInstant(list, energy, length, airborne, burst, weaponId = null) {
    if (weaponId) {
      const ids = this.variants(weaponId);
      if (ids.length) list = ids;
    }
    let best = null;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (best === null || this.#betterInstant(v, best, energy, length, airborne, burst)) best = v;
    }
    return best ?? this.family(energy ? 'Laser' : 'Tracer');
  }

  /** True when the candidates of an instant shot differ in splash (the following burst decides, see Effects) */
  splashAmbiguous(list) {
    let withSplash = false;
    let without = false;
    for (let i = 0; i < list.length; i++) { if (list[i].splash > 0) withSplash = true; else without = true; }
    return withSplash && without;
  }

  /**
   * Impact GLB name of a variant: the fixed name (…_S / _M / _L) or base + size class by splashRadius (S < impactClassFrom.M
   * ≤ M < impactClassFrom.L ≤ L), falling back along WEAPON_FX.impactClassOrder to a class that exists. null = none.
   */
  impactName(base, splash) {
    if (!base) return null;
    if (SIZE_CLASS.test(base)) return this.available.has(base) ? base : null;
    const from = WEAPON_FX.impactClassFrom;
    const cls = splash >= from.L ? 'L' : splash >= from.M ? 'M' : 'S';
    for (const c of WEAPON_FX.impactClassOrder[cls]) {
      const name = `${base}_${c}`;
      if (this.available.has(name)) return name;
    }
    return null;
  }

  // ---------------------------------------------------------------- building

  // weapon id -> races whose exclusive part sets ('Set' or 'Set:kind') or vehicles carry it
  #collectOwners(stats) {
    const add = (weapons, race) => {
      for (const w of weapons ?? []) {
        const has = this.owners.get(w.id) ?? '';
        if (!has.includes(race)) this.owners.set(w.id, has + race);
      }
    };
    for (const [race, def] of Object.entries(stats.races ?? {})) {
      for (const entry of def.exclusive?.partSets ?? []) {
        const [set, only] = entry.split(':');
        const part = stats.parts?.[set];
        for (const kind of only ? [only] : Object.keys(part ?? {})) add(part?.[kind]?.weapons, race);
      }
      for (const id of def.exclusive?.vehicles ?? []) add(stats.vehicles?.[id]?.weapons, race);
    }
  }

  #add(s) {
    let def = this.data.weapons?.[s.id];
    let family = def?.family;
    if (!family || !this.data.families?.[family]) {
      family = familyByRule(s);
      if (!this.unmapped.includes(s.id)) this.unmapped.push(s.id);
      def = null;
    }
    const v = this.#variant(s, family, def);
    if (!this.byId.has(s.id)) this.byId.set(s.id, []);
    this.byId.get(s.id).push(v);
    if (v.speed > 0) {
      if (!this.bySpeed.has(v.speed)) this.bySpeed.set(v.speed, []);
      this.bySpeed.get(v.speed).push(v);
    } else if (s.class !== 'melee' && !s.cone) {
      this.#addColor(v.sigColor, v);   // main / blocked / pierce / deflected shot: projectileColor || damage colour
    }
    if (s.cone) this.#addColor(v.sigColor, v);   // a blocked flame shot is drawn as a tracer in its colour
    // pellets (spread) use the damage-type colour even when the weapon has a projectileColor
    if (v.speed <= 0 && s.spread > 0 && v.damageColor !== v.sigColor) this.#addColor(v.damageColor, v);
  }

  #addColor(color, v) {
    if (color === NONE) return;
    if (!this.byColor.has(color)) this.byColor.set(color, []);
    const list = this.byColor.get(color);
    if (!list.includes(v)) list.push(v);
  }

  /** Resolved visual record of one weapon (s = stats object, null for a family fallback) */
  #variant(s, family, def) {
    const fam = this.data.families?.[family] ?? {};
    const pick = (key) => (def && Object.hasOwn(def, key) ? def[key] : fam[key]);
    const energy = s ? energyOf(s) : false;
    const speed = s?.projectileSpeed ?? 0;
    const splash = s?.splashRadius ?? 0;
    const fallbackSize = pick('fallbackSize') ?? WEAPON_FX.defaultSize;
    const dataSize = s?.projectileSize ?? 0;
    const cc = WEAPON_FX.combatColors;
    const damageColor = energy ? cc.energy : cc.physical;
    const wobble = pick('wobble');
    const targets = s?.targets;
    const v = {
      id: s?.id ?? null,
      family,
      stats: s,
      energy,
      speed,
      splash,
      range: s?.range ?? 0,
      airOnly: Array.isArray(targets) && targets.includes('air') && !targets.includes('ground'),
      projectile: pick('projectile') ?? null,
      muzzle: pick('muzzle') ?? null,
      impact: this.impactName(pick('impact') ?? null, splash),
      impactScale: pick('impactScale') ?? NONE,
      muzzleScale: pick('muzzleScale') ?? NONE,
      color: colorInt(pick('color')),             // visual override (fxModels) – wins over projectileColor
      dataColor: colorInt(s?.projectileColor),     // stats projectileColor
      trailColor: colorInt(pick('trailColor')),
      maker: null,                                  // set on maker variants only (made())
      owners: s ? this.owners.get(s.id) ?? '' : '',
      kinetic: false,                               // maker variant of a kinetic shot: fxColor for muzzle / impact only
      fxColor: NONE,
      fallbackSize,
      size: (dataSize > 0 ? dataSize : fallbackSize) * WEAPON_FX.sizeScale,   // visual size of this weapon
      beamWidth: pick('beamWidth') ?? 1,
      sideBeam: pick('sideBeam') ?? null,           // [NM3-W1b] { width, strength } of the 2nd … shot of a burst (× the first)
      groundWave: pick('groundWave') === true,      // [NM3-W1b] discharge: wave over the ground, never a shot line
      wobbleHz: Array.isArray(wobble) ? wobble[0] : 0,
      wobbleAmp: Array.isArray(wobble) ? wobble[1] : 0,
      // signature (what Effects receives)
      sigSize: dataSize,
      sigShape: s ? (s.projectileShape || VFX.projectile.defaultShape[energy ? 'energy' : 'physical']) : '',
      sigColor: s ? colorInt(speed > 0 ? s.projectileColor : (s.projectileColor || damageColor)) : NONE,
      damageColor,
    };
    return v;
  }

  #projectileFamily(size, shape, speed) {
    let fam = 'Shell';
    if (shape === 'missile') fam = size >= RULE.heavyMissileSize ? 'RocketHeavy' : 'Rocket';
    else if (shape === 'bolt') fam = 'Bolt';
    else if (shape === 'orb') fam = 'Plasma';
    else if ((size > 0 && size <= RULE.tracerMaxSize) || (!(size > 0) && speed >= RULE.tracerMinSpeed)) fam = 'Tracer';
    return this.family(fam) ?? this.family('Shell');
  }

  // a better than b for an instant shot (rules of pickInstant)
  #betterInstant(a, b, energy, length, airborne, burst) {
    const ea = a.energy === energy;
    const eb = b.energy === energy;
    if (ea !== eb) return ea;
    if (burst !== NONE) {
      const sa = (a.splash > 0) === (burst > 0);
      const sb = (b.splash > 0) === (burst > 0);
      if (sa !== sb) return sa;
    }
    if (a.airOnly !== b.airOnly) return a.airOnly === airborne;
    const ca = a.range * WEAPON_FX.rangeSlack >= length;
    const cb = b.range * WEAPON_FX.rangeSlack >= length;
    if (ca !== cb) return ca;
    if (a.range !== b.range) return ca ? a.range < b.range : a.range > b.range;
    return false; // keep file order
  }

  #collectAmbiguous() {
    const describe = (key, list) => {
      const fams = new Set(list.map((v) => v.family));
      const ids = [...new Set(list.map((v) => v.id))];
      if (ids.length > 1) this.ambiguous.push(`${key}: ${ids.join(', ')}${fams.size > 1 ? ` (families ${[...fams].join(' / ')})` : ''}`);
    };
    for (const [speed, list] of this.bySpeed) {
      const groups = new Map();
      for (const v of list) {
        const k = `${v.sigSize}|${v.sigShape}|${v.sigColor}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(v);
      }
      for (const [k, g] of groups) describe(`projectile ${speed}|${k}`, g);
    }
    for (const [color, list] of this.byColor) describe(`instant #${color.toString(16).padStart(6, '0')}`, list);
  }
}

// unknown-signature rule thresholds (visual family only)
const RULE = WEAPON_FX.familyRule;

/** Family of a weapon missing in fxModels.json (by class, cone, shape and damage type) */
export function familyByRule(s) {
  const energy = energyOf(s);
  if (s.class === 'melee') return energy ? 'MeleeEnergy' : (s.splashRadius > 0 ? 'MeleeHeavy' : 'Melee');
  if (s.cone) return 'Flame';
  if (s.class === 'area') return 'EmpWave';
  const speed = s.projectileSpeed ?? 0;
  if (speed > 0) {
    const shape = s.projectileShape || VFX.projectile.defaultShape[energy ? 'energy' : 'physical'];
    const size = s.projectileSize ?? 0;
    if (shape === 'missile') return size >= RULE.heavyMissileSize ? 'RocketHeavy' : 'Rocket';
    if (shape === 'bolt') return 'Bolt';
    if (shape === 'orb') return energy ? 'Plasma' : 'Shell';
    if (s.class === 'artillery') return 'Artillery';
    if ((size > 0 && size <= RULE.tracerMaxSize) || (!(size > 0) && speed >= RULE.tracerMinSpeed)) return 'Tracer';
    return 'Shell';
  }
  return energy ? 'Laser' : 'Tracer';
}
