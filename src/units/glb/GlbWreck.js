// Steel Men – wreck / ruin of a destroyed GLB vehicle or building (docs/notes/glb-deploy.md). Visual only: the unit is
// already dead and removed in the simulation; its model moves to a standalone group in the scene, plays its destroy
// (explode / crash) clip, keeps the last frame GLB_MODELS.wreckHold s, sinks into the ground and is released.
// Runs on Effects.custom (render time) like the falling aircraft. Units hidden at death (fog of war) leave no wreck.
import * as THREE from 'three';
import { GLB_MODELS } from '../../config.js';

/** True when the object and all its parents are visible */
function shown(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/**
 * Detaches a GLB model from its dead unit and plays the wreck. Returns false (nothing done – the caller disposes the
 * model as before) when there is no effects system, the model is not a GLB one or the unit is not visible.
 * @param {object} world   World (scene, effects)
 * @param {THREE.Object3D} unit  the dead unit (model is somewhere below it)
 * @param {object} model   GlbUnitModel | GlbStructureModel
 */
export function startGlbWreck(world, unit, model) {
  if (!model?.isGlbModel || typeof model.playDestroy !== 'function' || !world?.effects?.custom || !world.scene) return false;
  if (world.effects.headless || !shown(unit)) return false;   // save restore: no visuals
  model.setHighlighted(false);   // (#5) hovered at death: Highlight.js no longer reaches the model (procModel is null)
  unit.updateMatrixWorld(true);
  const ghost = new THREE.Group();
  ghost.name = 'glbWreck';
  world.scene.add(ghost);
  ghost.attach(model);   // keeps the world transform (unit position, yaw, model scale)
  const length = model.playDestroy();
  const hold = length + GLB_MODELS.wreckHold;
  const sink = GLB_MODELS.wreckSink;
  const depth = GLB_MODELS.wreckSinkDepth;
  let t = 0;
  world.effects.custom(hold + sink, (dt) => {
    t += dt;
    model.tickWreck(dt);
    if (t > hold) ghost.position.y = -depth * Math.min(1, (t - hold) / sink);
  }, () => {
    world.scene.remove(ghost);
    model.dispose();
  });
  return true;
}

/**
 * Falling aircraft (Aircraft.destroy): the model burns ('burn' loop) while the ghost falls; call the returned
 * function every fall step with dt, and land() at the impact (plays 'crash'). null when the model is not a GLB one.
 */
export function glbCrashDriver(model) {
  if (!model?.isGlbModel || typeof model.playBurn !== 'function') return null;
  model.playBurn();
  return { step: (dt) => model.tickWreck(dt), land: () => model.playCrash() };
}
