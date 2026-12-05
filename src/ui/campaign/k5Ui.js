// Steel Men – UI + effects layer of the K5 mechanics (campaign II). One facade for main.js (docs/notes/k5-w2.md):
//   const k5 = attachK5Ui({ world, scene, camera, cameraCtl: { controls, keys: cameraKeys }, hudRoot: document.body,
//                           commandBus, localTeam: () => localTeam(), minimap });
//   k5.update(dt);     // every frame, after edgeScroll.update(dt) and before controls.update()
//   k5.refresh();      // after a save restore (next to campaignHud.attach)
//   k5.dispose();      // end of the match
//   [M05] await k5.playIntro(); k5.holdIntro(text); k5.finishIntro();  // mission JSON `intro` before tick 0 (MissionIntro.js)
// Reads `world.scenario.k5` / `.k5cine` (events + snapshot) only; without them it does nothing (returns a no-op handle).
// Writes nothing to the simulation except the command `scnSkip` (Cinematic skip).
import { MechanicsFx } from './MechanicsFx.js';
import { MechanicsHud } from './MechanicsHud.js';
import { Cinematic } from './Cinematic.js';
import { registerK5Texts } from './k5/texts.js';
import { MinimapMechanics } from './k5/MinimapMechanics.js';
import { MissionIntro, introOf } from './MissionIntro.js';

const NOOP = Object.freeze({ update() {}, refresh() {}, dispose() {}, introSeconds: 0, playIntro: async () => 'none', holdIntro() {}, finishIntro() {}, fx: null, hud: null, cinematic: null, active: false });

/**
 * @param {{ world: object, scene: import('three').Scene, camera: import('three').PerspectiveCamera,
 *           cameraCtl?: { controls?: object, keys?: object, edgeScroll?: object }, hudRoot?: HTMLElement,
 *           commandBus?: { submit: (cmd: object) => void }, localTeam?: number|(() => number) }} opts
 * @returns {{ update: (dt: number) => void, refresh: () => void, dispose: () => void,
 *             fx: MechanicsFx|null, hud: MechanicsHud|null, cinematic: Cinematic|null, active: boolean }}
 */
export function attachK5Ui({ world, scene, camera, cameraCtl = {}, hudRoot = document.body, commandBus = null, localTeam = 0, minimap = null, voice = null } = {}) {
  const sc = world?.scenario;
  if (!sc || (!sc.k5 && !sc.k5cine && !introOf(sc.def))) return NOOP; // [M05] a mission intro alone also needs the cutscene
  registerK5Texts();
  const controls = cameraCtl.controls ?? window.steelMen?.controls ?? null;
  const fx = new MechanicsFx({ scene, world, controls: controls ?? { target: camera.position }, parent: hudRoot });
  const hud = new MechanicsHud({ parent: hudRoot });
  const miniLayer = minimap?.setLayer ? new MinimapMechanics({ world }) : null; // shade / heat front on the minimap
  minimap?.setLayer?.(miniLayer);
  const cinematic = new Cinematic({ parent: hudRoot, camera, cameraCtl: { ...cameraCtl, controls }, commandBus, localTeam });
  fx.attach(sc);
  hud.attach(sc);
  cinematic.attach(sc);
  const intro = new MissionIntro({ world, scene, cinematic, fx, voice }); // [M05] pre-start intro (mission JSON `intro`), voice = CampaignHud's dubbing
  const handle = {
    fx, hud, cinematic,
    get active() { return cinematic.active; },
    /** [M05] Seconds of the mission intro (0 = none); co-op adds them to the Continue barrier timeout */
    introSeconds: introOf(sc.def)?.seconds ?? 0,
    /** [M05] Plays the mission intro before tick 0 → 'done' | 'skipped' | 'none'; the shot stays until finishIntro() */
    playIntro: () => intro.play(world.scenario?.def),
    holdIntro: (text) => intro.hold(text),
    finishIntro: () => intro.finish(),
    update(dt) {
      cinematic.update(dt);   // first: it overrides the camera before the effects read controls.target
      intro.update();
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
      if (miniLayer) { minimap.setLayer(null); miniLayer.dispose(); }
      intro.dispose();
      cinematic.dispose();
      hud.dispose();
      fx.dispose();
    },
  };
  return handle;
}
