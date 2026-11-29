// Steel Men – [K8-W1] UI + effects of the K8 mechanics (Venus campaign): ARTY circles, SHIELD bubble, flooded footbridge
// (FLOOD). One facade for main.js, same signature as attachK5Ui (docs/notes/k8-w1.md):
//   const k8 = attachK8Ui({ world, scene, camera, cameraCtl, hudRoot: document.body, commandBus, localTeam: () => localTeam() });
//   k8.update(dt);   // every frame
//   k8.refresh();    // after a save restore (next to campaignHud.attach / k5Ui.refresh)
//   k8.dispose();    // end of the match
// Reads scenario events + snapshots only, writes nothing to the simulation. Without world.scenario it is a no-op handle.
import { ArtyFx } from './ArtyFx.js';
import { ShieldFx } from './ShieldFx.js';
import { FloodFx } from './FloodFx.js';
import { artySnapshot } from '../../../game/scenario/scripts/artillerySalvo.js';
import { floodSnapshot } from '../../../game/scenario/scripts/floodBridge.js';

const NOOP = Object.freeze({ update() {}, refresh() {}, dispose() {}, arty: null, shield: null, flood: null });

class K8Ui {
  constructor({ world, scene }) {
    this.world = world;
    this.scene = scene;
    this.sc = null;
    this.arty = new ArtyFx({ scene, world });
    this.shield = new ShieldFx({ scene, world });
    this.flood = new FloodFx({ scene, world });
    this.onWarn = (e) => this.arty.warn(e.id, e.index ?? 0, e.x, e.z, e.r, e.seconds);
    this.onHit = (e) => this.arty.hit(e.id, e.index ?? 0, e.x, e.z, e.r);
    this.onEnd = (e) => this.arty.end(e.id);
    this.onShield = (e) => { if (e?.on) this.shield.pulse(e.id); };
    this.onFlood = (e) => this.flood.set(e);
  }

  /** Listens to a scenario and rebuilds the state from its snapshots (also after a restore) */
  attach(sc) {
    this.#detach();
    this.arty.clear();
    this.shield.clear();
    this.flood.clear();
    if (!sc) return;
    this.sc = sc;
    sc.on('artyWarn', this.onWarn);
    sc.on('artyHit', this.onHit);
    sc.on('artyEnd', this.onEnd);
    sc.on('shield', this.onShield);
    sc.on('flood', this.onFlood);
    for (const s of artySnapshot(sc)) {
      for (let k = 0; k < s.pending.length; k++) {
        const c = s.pending[k];
        this.arty.warn(s.id, k, c.x, c.z, c.r, s.warnSeconds, c.secondsLeft);
      }
    }
    for (const z of floodSnapshot(sc)) this.flood.set(z);
    // shield bubbles read sc.k8 every frame – nothing to restore
  }

  #detach() {
    if (!this.sc) return;
    this.sc.off('artyWarn', this.onWarn);
    this.sc.off('artyHit', this.onHit);
    this.sc.off('artyEnd', this.onEnd);
    this.sc.off('shield', this.onShield);
    this.sc.off('flood', this.onFlood);
    this.sc = null;
  }

  update(dt) {
    this.arty.update(dt);
    this.shield.update(dt);
    this.flood.update(dt);
  }

  refresh() { this.attach(this.world?.scenario ?? null); }

  dispose() {
    this.#detach();
    this.arty?.dispose();
    this.shield?.dispose();
    this.flood?.dispose();
    this.arty = this.shield = this.flood = null;
    this.world = this.scene = null;
  }
}

/**
 * @param {{ world: object, scene: import('three').Scene, camera?: object, cameraCtl?: object, hudRoot?: HTMLElement,
 *           commandBus?: object, localTeam?: number|(() => number) }} opts
 * @returns {{ update: (dt: number) => void, refresh: () => void, dispose: () => void, arty: ArtyFx|null,
 *             shield: ShieldFx|null, flood: FloodFx|null }}
 */
export function attachK8Ui({ world, scene } = {}) {
  if (!world?.scenario || !scene) return NOOP;
  const ui = new K8Ui({ world, scene });
  ui.attach(world.scenario);
  return ui;
}
