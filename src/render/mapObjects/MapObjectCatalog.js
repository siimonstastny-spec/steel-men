// Steel Men – [K11-mapObjects] map object table (data/mapObjects.json): role / kind + culture → GLB file + root node.
// Visual only. The code knows no culture or faction names: cultures, kits and models all come from the table, the
// fallback culture and the planet → culture map from MAP_OBJECTS (config.js). Seeded choices use the structure seed
// (mulberry32), never Math.random, so every client builds the same town.
import { MAP_OBJECTS } from '../../config.js';

let tablePromise = null; // fetched once per page (the table is static data)

/** Loads data/mapObjects.json once; a failed fetch is not cached (the next map tries again) */
export function loadMapObjectTable(url = MAP_OBJECTS.table) {
  if (!tablePromise) {
    const job = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`[mapObjects] ${url}: HTTP ${res.status}`);
      return res.json();
    });
    job.catch(() => { if (tablePromise === job) tablePromise = null; });
    tablePromise = job;
  }
  return tablePromise;
}

/** Small seeded generator (mulberry32): returns () => [0, 1) */
export function seededRng(seed) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 32-bit hash of a few integers (seeds of tiles / fallback structures) */
export function hashInts(...values) {
  let h = 2166136261 >>> 0;
  for (const v of values) {
    h ^= (v | 0) >>> 0;
    h = Math.imul(h, 16777619) >>> 0;
    h ^= h >>> 13;
  }
  return h >>> 0;
}

const SCORE_EXACT = 4;    // model made for the structure's culture
const SCORE_FALLBACK = 2; // model of the fallback culture (MAP_OBJECTS.fallbackCulture)
const SCORE_ANY = 1;      // model without culture ('*'): any culture may use it
const SCORE_VARIANT = 2;  // bonus when the model's variant is the structure's variant
const SCORE_PLANET = 8;   // bonus of a model limited to the map's planet (planets: [...]): beats any culture match

export class MapObjectCatalog {
  /** @param {object} table  parsed data/mapObjects.json */
  constructor(table) {
    this.table = table ?? {};
    this.kits = this.table.kits ?? {};
    this.objects = this.table.objects ?? {};
    this.house = this.table.house ?? null;
    this.wall = this.table.wall ?? null;
    this.fence = this.table.fence ?? null;
    this.stateSuffix = this.table.stateSuffix ?? {};
    this.destroySuffix = this.table.destroySuffix ?? '_Destroy';
    // GLB files (without .glb) that have a <File><destroySuffix>.glb next to them; others fall back to the ruin root
    this.destroyFiles = new Set(Array.isArray(this.table.destroyFiles) ? this.table.destroyFiles : []);
    this.fallbackCulture = MAP_OBJECTS.fallbackCulture;
  }

  /** Kit file of a culture (fallback culture's kit when it has none), or null */
  kitFile(culture) {
    return this.kits[culture] ?? this.kits[this.fallbackCulture] ?? null;
  }

  /** Root node name of a kit module for a culture, or null without a kit */
  kitRoot(culture, module) {
    const file = this.kitFile(culture);
    return file && module ? { file, root: `${file}_${module}` } : null;
  }

  /** Table entry of a structure: objects[kind], then objects[role]; null = special role or rock */
  entryFor(structure) {
    const kind = structure.kind;
    if (kind && this.objects[kind]) return this.objects[kind];
    return this.objects[structure.role] ?? null;
  }

  /**
   * Best models of an entry for a culture + variant + map planet: every candidate with the top score (file + root
   * resolved), in table order. A model with `planets` is only for maps of those planets (map def.planet, e.g. interior,
   * station). [] when none fits (→ rock).
   */
  candidates(entry, culture, variant, planet = null) {
    const out = [];
    let best = 0;
    for (const m of entry?.models ?? []) {
      const c = m.culture ?? '*';
      let score = c === culture ? SCORE_EXACT : c === this.fallbackCulture ? SCORE_FALLBACK : c === '*' ? SCORE_ANY : 0;
      if (!score) continue;
      if (Array.isArray(m.planets)) {
        if (!m.planets.includes(planet)) continue;
        score += SCORE_PLANET;
      }
      if (m.variant) {
        if (m.variant !== variant) continue;
        score += SCORE_VARIANT;
      }
      const ref = m.kitModule ? this.kitRoot(culture, m.kitModule) : (m.file && m.root ? { file: m.file, root: m.root } : null);
      if (!ref) continue;
      if (m.cultureAtlas) ref.cultureAtlas = true; // drawn with the structure culture's atlas + colours
      if (m.mid) ref.mid = m.mid; // [UPR2c] root (same file) of the centre piece of a line, e.g. the arched bridge piece
      if (score > best) { best = score; out.length = 0; }
      if (score === best) out.push(ref);
    }
    return out;
  }
}
