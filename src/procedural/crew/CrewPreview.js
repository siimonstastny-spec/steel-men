// Steel Men – console preview of the procedural crew (block B5): a squad of crew members per race in a row. Own
// requestAnimationFrame loop (UI side – performance.now is fine here, never the simulation): alternates idle and run every
// PROC_CREW.preview.switchEvery seconds. [OL4-W1] the old concept GLB crew behind (option `original`) is gone.
//   const { spawnCrewPreview } = await import('./src/procedural/crew/CrewPreview.js');
//   const p = await spawnCrewPreview(steelMen.scene, { x: 0, y: 0, z: 0 });          // squad of 5, race venus, next to the camera target
//   p.mode = 'run' | 'idle' | 'auto';  p.teamColor('#ff3030');  p.stats();  p.dispose();
//   spawnCrewPreview(scene, pos, { races: ['venus'], batching: true, scale: 0.5 })
import { loadBuildingStyles } from '../BuildingStyle.js';
import { loadStats, getStats } from '../../data/Stats.js';
import { PROC_CREW } from '../../config.js';
import { createFrameGate } from '../../core/Graphics.js';
import { ProcCrewMember, hasProcCrew } from './ProcCrew.js';

const P = PROC_CREW.preview;

/** Local offsets of n members in rows (as Crew.formation, front row towards +Z) */
function formation(n, spacing) {
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const out = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? n - row * cols : cols;
    out.push({ x: ((i % cols) - (inRow - 1) / 2) * spacing, z: ((rows - 1) / 2 - row) * spacing });
  }
  return out;
}

/**
 * @param {THREE.Object3D} scene
 * @param {{x:number, y?:number, z:number}} position
 * @param {object} [o] { races = ['venus'], squad = PROC_CREW.preview.squad, teamColor, batching = false,
 *   scale (default stats.crew.modelScale), mode = 'auto', force = false (build the proc crew of a race
 *   that is not in PROC_CREW.races / while procedural models are off; without it such a race is skipped with a warning) }
 * @returns handle { models, mode, teamColor(c), stats(), dispose() }
 */
export async function spawnCrewPreview(scene, position = { x: 0, y: 0, z: 0 }, {
  races = ['venus'], squad = P.squad, teamColor = PROC_CREW.defaultTeamColor, batching = false, scale, mode = 'auto',
  force = false,
} = {}) {
  await Promise.all([loadStats(), loadBuildingStyles()]);
  const crewData = getStats().crew;
  const s = scale ?? crewData.modelScale ?? 1;
  const offsets = formation(squad, crewData.formationSpacing ?? P.spacing);
  const handle = { models: [], mode, time: 0, disposed: false, dispose: null };
  handle.teamColor = (c) => {
    for (const m of handle.models) m.setTeamColor(c);
  };
  handle.stats = () => handle.models.map((m) => ({ race: m.race, index: m.index, ...m.stats(), dims: m.dims, batched: m.batched }));
  try {
    let slot = 0;
    for (const race of races) {
      if (!force && !hasProcCrew(race)) { console.warn(`[CrewPreview] race ${race} has no procedural crew (PROC_CREW.races); pass force: true`); continue; }
      const r = slot++;
      const baseX = position.x + r * P.gap * squad * 0.5;
      for (const [i, off] of offsets.entries()) {
        const m = new ProcCrewMember({ race, teamColor, index: i });
        m.scale.setScalar(s);
        m.position.set(baseX + off.x, position.y ?? 0, position.z + off.z);
        scene.add(m);
        if (batching) m.enableBatching();
        handle.models.push(m);
      }
    }
  } catch (err) {
    for (const m of handle.models) m.dispose();
    throw err;
  }

  const gate = createFrameGate();   // [GFX1] FPS cap of the setting; dt covers the skipped rAFs
  let raf = 0;
  const loop = (now) => {
    raf = requestAnimationFrame(loop);
    if (!gate.shouldRender(now)) return;
    const dt = Math.max(0, Math.min(P.maxDelta, gate.dt));
    handle.time += dt;
    const run = handle.mode === 'run' || (handle.mode === 'auto' && Math.floor(handle.time / P.switchEvery) % 2 === 1);
    for (const m of handle.models) {
      m.setMotion(run ? P.runSpeed : 0);
      m.tick(dt);
    }
  };
  raf = requestAnimationFrame(loop);

  handle.dispose = () => {
    if (handle.disposed) return;
    handle.disposed = true;
    cancelAnimationFrame(raf);
    for (const m of handle.models) m.dispose();
    handle.models.length = 0;
  };
  return handle;
}

/**
 * The proc crew of every race of PROC_CREW.preview.compareRaces side by side (forced even for races outside
 * PROC_CREW.races). Same handle as spawnCrewPreview. [OL4-W1] no GLB original behind any more.
 *   const { spawnCrewCompare } = await import('./src/procedural/crew/CrewPreview.js');
 *   const p = await spawnCrewCompare(steelMen.scene, { x: 0, y: 0, z: 0 });  // p.mode = 'idle'; p.dispose();
 */
export function spawnCrewCompare(scene, position = { x: 0, y: 0, z: 0 }, o = {}) {
  return spawnCrewPreview(scene, position, {
    races: P.compareRaces, squad: P.compareSquad, batching: true, force: true, ...o,
  });
}
