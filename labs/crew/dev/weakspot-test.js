// STEEL MEN: Crew - weak spot test (block C61, dev page, no three.js): the weak spots of data/defense.json (as the
// simulation computes them: src/sim/raycast.js weakSpotCenter) against the shapes the player sees
// (src/view/assets/monsterShapes.js, scaled like src/view/MonstersView.js: height x tier size, sideways x the width stretch
// clamp(radius / height / footprint, DEFENSE_VIEW.widthMin, widthMax), turned by yaw). For every type, tier and a few yaws:
//   - the ball's centre lies within the reserve (ball radius - the part's largest half axis) of the reference part's centre,
//   - the ball covers the part (radius >= its largest half axis),
//   - data tiers.list[].size equals DEFENSE_VIEW.tiers.<view>.size.
// Reference part per family (REF below): the largest 'ball' on the head bone; spitter = the largest green sac part.
// A new model / family: add its selector to REF (or make its head the largest head ball). Output ALL OK / FAIL.
// [C80] A family with a GLB model (monsterShapes.js `model`) is checked against the MODEL (what the player sees once
// it has loaded): the reference part of spot k = the k-th box of `weakRef` in models/monsters/<file>.json (written by
// blender/monsters/build_monster.py next to the GLB), the width stretch uses model.footprint. The procedural fallback
// shape of such a family is not checked (it is only drawn while the model loads).

import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { weakSpotCenter } from '../src/sim/raycast.js';
import { clamp } from '../src/sim/math.js';
import { ARENA_RULES, DEFENSE_VIEW } from '../src/config.js';
import { MONSTER_SHAPES, MONSTER_SHAPE_FALLBACK } from '../src/view/assets/monsterShapes.js';

const SPITTER_SAC_COLOR = 0x9cff3a;   // monsterShapes.js spitter: the acid sac's own colour
/** Which shape part a family's weak spot k mirrors (part filter; the largest matching part by volume wins) */
const REF = Object.freeze({
  spitter: [(p) => p.b === 'body' && p.c === SPITTER_SAC_COLOR],
});
const REF_DEFAULT = [(p) => p.b === 'head' && p.g === 'ball'];
const YAWS = [0, Math.PI / 2, -2.2, Math.PI];
const POS = { x: 13, z: -7 };         // any point: the comparison is relative
const EPS = 1e-6;
const MODEL_WIDTH_EPS = 0.005;        // [C80] model width stretch allowed off 1 (footprint rounded to 3 places)

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

const volume = (p) => p.s[0] * p.s[1] * p.s[2];

/** The reference part of spot k in the family (largest by volume among the filter's matches), or null */
function refPart(familyName, shape, k) {
  const filters = REF[familyName] ?? REF_DEFAULT;
  const f = filters[k] ?? filters[filters.length - 1];
  let best = null;
  for (const p of shape.parts) if (f(p) && (!best || volume(p) > volume(best))) best = p;
  return best;
}

/** [C80] Reference part of spot k from a model sidecar: the k-th weakRef box as a part { p: centre, s: full size } */
function modelPart(meta, k) {
  const boxes = Object.values(meta.weakRef).filter(Boolean);
  const b = boxes[k] ?? boxes[boxes.length - 1];
  return b ? { p: b.center, s: b.half.map((h) => h * 2) } : null;
}

/** World centre and largest half axis of a rest-pose part as MonstersView draws it (no animation) */
function viewPart(p, m, width, size) {
  const sy = m.height * size;          // MonstersView: size = height x tier size
  const sxz = sy * width;              // ... x the width stretch sideways
  const lx = p.p[0] * sxz, lz = p.p[2] * sxz;
  const c = Math.cos(m.yaw), s = Math.sin(m.yaw);   // makeRotationY(yaw)
  const half = Math.max(p.s[0] * 0.5 * sxz, p.s[1] * 0.5 * sy, p.s[2] * 0.5 * sxz);   // ball / box unit size 1
  return { x: m.x + lx * c + lz * s, y: p.p[1] * sy, z: m.z - lx * s + lz * c, half };
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  const balance = await load('../data/balance.json');
  const defense = await load('../data/defense.json');
  const arena = await load('../data/arenas/defense.json');
  const b = { ...balance, defense };
  const sim = new ArenaSim({ balance: b, arena, match: resolveMatch(b, 'defense', { allies: 0 }), rules: ARENA_RULES, seed: 1 });
  const def = sim.world.defense;
  const cfg = DEFENSE_VIEW;

  // tier sizes: data (simulation) = view config
  for (const tier of def.tiers) {
    const vt = cfg.tiers[tier.view] ?? cfg.tiers[cfg.tierFallback];
    check(Math.abs(tier.size - vt.size) < EPS, `tier ${tier.view}: data size = DEFENSE_VIEW.tiers size`, `${tier.size} / ${vt.size}`);
  }

  const ws = { x: 0, y: 0, z: 0, r: 0 };
  const modelMeta = new Map();   // [C80] model file -> sidecar json (null = missing)
  for (const type of def.types) {
    const famName = MONSTER_SHAPES[type.view?.family] ? type.view.family : MONSTER_SHAPE_FALLBACK;
    const shape = MONSTER_SHAPES[famName];
    if (type.weakSpots.length === 0) { log(`--   ${type.id}: no weak spot (body only)`); continue; }
    let meta = null;
    if (shape.model) {   // [C80] reference = the model's weakRef boxes
      if (!modelMeta.has(shape.model.file)) {
        modelMeta.set(shape.model.file, await load(`../${cfg.models.dir}${shape.model.file}.json`).catch(() => null));
      }
      meta = modelMeta.get(shape.model.file);
      if (!meta?.weakRef) { check(false, `${type.id}: model sidecar ${cfg.models.dir}${shape.model.file}.json with weakRef`); continue; }
    }
    const footprint = shape.model ? shape.model.footprint : shape.footprint;
    const rawWidth = type.radius / Math.max(1e-3, type.height) / footprint;
    if (shape.model) {   // [C80 review] model.footprint is a copy of radius / height: the model must not be stretched
      check(Math.abs(rawWidth - 1) < MODEL_WIDTH_EPS, `${type.id}: model.footprint (${famName}) = radius / height of the type`,
        `${footprint} vs ${(type.radius / type.height).toFixed(4)} (width x${rawWidth.toFixed(4)})`);
    }
    const width = clamp(rawWidth, cfg.widthMin, cfg.widthMax);
    for (let k = 0; k < type.weakSpots.length; k++) {
      const part = meta ? modelPart(meta, k) : refPart(famName, shape, k);
      if (!part) { check(false, `${type.id} spot ${k}: reference part found in family ${famName}${meta ? ' (model weakRef)' : ''}`); continue; }
      // worst case over tiers / yaws: the largest (centre gap - reserve); OK while it stays <= 0
      let worstExcess = -Infinity, worst = 0, worstReserve = 0;
      for (const tier of def.tiers) {
        for (const yaw of YAWS) {
          const m = { x: POS.x, z: POS.z, yaw, radius: type.radius, height: type.height };
          weakSpotCenter(m, type, tier, k, ws);
          const v = viewPart(part, m, width, tier.size);
          const d = Math.hypot(ws.x - v.x, ws.y - v.y, ws.z - v.z);
          const reserve = ws.r - v.half;   // < 0 = the ball does not even cover the part
          if (d - reserve > worstExcess) { worstExcess = d - reserve; worst = d; worstReserve = reserve; }
        }
      }
      const covers = worstReserve >= 0 && worstExcess <= EPS;
      const s = type.weakSpots[k];
      check(covers, `${type.id} spot ${k} (${famName}): matches the shape part at every tier / yaw`,
        `worst centre gap ${worst.toFixed(3)} m <= reserve ${worstReserve.toFixed(3)} m; width x${width.toFixed(3)}`
        + `${rawWidth !== width ? ' (clamped!)' : ''}; data at [${s.x}, ${s.y}, ${s.z}] r ${s.r}; part p [${part.p}] s [${part.s}]`);
    }
  }

  log('');
  log(failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">FAIL: ${failures}</span>`);
}

main().catch((e) => { log(`<span class="bad">FAIL: ${e.message}</span>`); console.error(e); });
