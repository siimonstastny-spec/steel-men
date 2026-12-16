// Steel Men – one GLB crew figure (Crew<Faction>.glb, CrewEarth.glb …) with the API Crew.js uses for procedural figures (ProcCrewMember):
// setMotion(speed) → run / idle loop, tick(dt), setTeamColor, enableBatching, dispose. Visual only.
import { GLB_MODELS } from '../../config.js';
import { GlbModel } from './GlbModel.js';

export class GlbCrewMember extends GlbModel {
  /** @param {object} o { teamColor, scale, phase 0..1 (squad members are not in lockstep) } */
  constructor(tpl, { phase = 0, ...opts }) {
    super(tpl, { ...opts, name: 'GlbCrew' });
    this.phase = phase;
    this.speed = 0;
    this.#loop(this.hasClip('idle') ? 'idle' : null);
  }

  setMotion(speed) { this.speed = speed; }

  tick(dt) {
    if (this.disposed) return;
    this.updateLod();
    this.#loop(this.speed > GLB_MODELS.moveEpsilon && this.hasClip('run') ? 'run' : 'idle');
    this.advance(dt);
  }

  // Loop switch with the member's phase offset (a squad never moves in perfect lockstep)
  #loop(name) {
    if (!name) return;
    const a = this.action(name);
    if (!a || a === this.loop) return;
    this.playLoop(name, GLB_MODELS.fade);
    a.time = this.phase * a.getClip().duration;
  }
}
