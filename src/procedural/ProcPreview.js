// Steel Men – console preview of procedural buildings, animated by a requestAnimationFrame loop of its own (UI side,
// never the simulation). Any style key of data/buildingStyles.json works. [OL4-W1] the old concept GLB that stood beside
// it for comparison is gone.
//   const p = await spawnProceduralPreview(scene, { x: 0, y: 0, z: 0 }, 'mars', '#c8302c');
//   p.producing = false;  p.model.stats();  p.dispose();
import { createProceduralStructure, loadBuildingStyles } from './registry.js';
import { styleKeys } from './BuildingStyle.js';
import { loadStats, unitStats } from '../data/Stats.js';
import { structureScale } from '../units/Structure.js';
import { createFrameGate } from '../core/Graphics.js';

/** Preview tuning */
export const PROC_PREVIEW = {
  maxDelta: 0.1,    // s – frame delta clamp (tab in background)
  teamColor: '#3a5ccc',   // default team colour of the preview
};

/**
 * Spawns a procedural structure (default the vehicle factory) at `position`. Returns a handle { model, producing, dispose() }.
 * @param {THREE.Object3D} scene
 * @param {{x:number, y:number, z:number}} position
 * @param {string} [raceKey]  style / race key (default: the first style of data/buildingStyles.json)
 * @param {THREE.ColorRepresentation} teamColor
 * @param {object} [opts] { id = 'factoryVehicle', producing = true, yaw = 0 }
 */
export async function spawnProceduralPreview(scene, position = { x: 0, y: 0, z: 0 }, raceKey = undefined, teamColor = PROC_PREVIEW.teamColor,
  { id = 'factoryVehicle', producing = true, yaw = 0 } = {}) {
  await Promise.all([loadStats(), loadBuildingStyles()]);
  const race = raceKey ?? styleKeys()[0];
  const stats = unitStats('structures', id, race);
  const scale = structureScale(stats);
  const model = createProceduralStructure(id, race, teamColor);
  if (!model) throw new Error(`[ProcPreview] no procedural model for ${id}`);
  model.scale.setScalar(scale);
  model.position.set(position.x, position.y ?? 0, position.z);
  model.rotation.y = yaw;
  scene.add(model);

  const handle = { model, producing, disposed: false, dispose: null };

  const gate = createFrameGate();   // [GFX1] FPS cap of the setting; dt covers the skipped rAFs
  let raf = 0;
  const tick = (now) => {
    raf = requestAnimationFrame(tick);
    if (!gate.shouldRender(now)) return;
    const dt = Math.min(PROC_PREVIEW.maxDelta, gate.dt);
    model.update(dt, handle.producing);
  };
  raf = requestAnimationFrame(tick);

  handle.dispose = () => {
    if (handle.disposed) return;
    handle.disposed = true;
    cancelAnimationFrame(raf);
    model.dispose();
  };
  return handle;
}
