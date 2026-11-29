// Steel Men – UI + effects layer of the K5 mechanics (campaign II). One facade for main.js (docs/notes/k5-w2.md):
//   const k5 = attachK5Ui({ world, scene, camera, cameraCtl: { controls, keys: cameraKeys }, hudRoot: document.body,
//                           commandBus, localTeam: () => localTeam() });
//   k5.update(dt);     // every frame, after edgeScroll.update(dt) and before controls.update()
//   k5.refresh();      // after a save restore (next to campaignHud.attach)
//   k5.dispose();      // end of the match
// Reads `world.scenario.k5` / `.k5cine` (events + snapshot) only; without them it does nothing (returns a no-op handle).
// Writes nothing to the simulation except the command `scnSkip` (Cinematic skip).
import { MechanicsFx } from './MechanicsFx.js';
import { MechanicsHud } from './MechanicsHud.js';
import { Cinematic } from './Cinematic.js';
import { registerK5Texts } from './k5/texts.js';

const NOOP = Object.freeze({ update() {}, refresh() {}, dispose() {}, fx: null, hud: null, cinematic: null, active: false });

/**
 * @param {{ world: object, scene: import('three').Scene, camera: import('three').PerspectiveCamera,
 *           cameraCtl?: { controls?: object, keys?: object, edgeScroll?: object }, hudRoot?: HTMLElement,
 *           commandBus?: { submit: (cmd: object) => void }, localTeam?: number|(() => number) }} opts
 * @returns {{ update: (dt: number) => void, refresh: () => void, dispose: () => void,
 *             fx: MechanicsFx|null, hud: MechanicsHud|null, cinematic: Cinematic|null, active: boolean }}
 */
export function attachK5Ui({ world, scene, camera, cameraCtl = {}, hudRoot = document.body, commandBus = null, localTeam = 0 } = {}) {
  const sc = world?.scenario;
  if (!sc || (!sc.k5 && !sc.k5cine)) return NOOP;
  registerK5Texts();
  const controls = cameraCtl.controls ?? window.steelMen?.controls ?? null;
  const fx = new MechanicsFx({ scene, world, controls: controls ?? { target: camera.position }, parent: hudRoot });
  const hud = new MechanicsHud({ parent: hudRoot });
  const cinematic = new Cinematic({ parent: hudRoot, camera, cameraCtl: { ...cameraCtl, controls }, commandBus, localTeam });
  fx.attach(sc);
  hud.attach(sc);
  cinematic.attach(sc);
  const handle = {
    fx, hud, cinematic,
    get active() { return cinematic.active; },
    update(dt) {
      cinematic.update(dt);   // first: it overrides the camera before the effects read controls.target
      fx.update(dt);
      hud.update(dt);
    },
    /** After a restore: scenario state again from the snapshots */
    refresh() {
      const cur = world.scenario;
      fx.attach(cur);
      hud.attach(cur);
      cinematic.attach(cur);
    },
    dispose() {
      cinematic.dispose();
      hud.dispose();
      fx.dispose();
    },
  };
  return handle;
}
