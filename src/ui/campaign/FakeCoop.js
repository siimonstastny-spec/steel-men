// Steel Men – [K7] development fakes for the co-op campaign UI, no network and no engine needed (like FakeScenario for the solo HUD).
//   const m = await import('./src/ui/campaign/FakeCoop.js');
//   // 1) menu: needs a MainMenu built with `coop: { createTransport, onStart }` (any stubs); then the fake session replaces CoopSession:
//   m.installFakeCoop(game.menu);            // coop.api = FakeCoopSession, createTransport = stub; then Campaign → "Play with two"
//   //    host: Create → a fake partner joins after 1.2 s, the "partner" confirms Ready 0.8 s after you; guest: Join <any code> → the fake host
//   //    chooses m.FAKE_CHOICE (set it to a real campaign / mission of the data) after 2 s; Start → onStart({ fake: true }, session)
//   // 2) in-game: m.startFakeCoopHud({ role: 'host' }) → FakeScenario (coop) + CampaignHud with the co-op panel; steelMen.fakeScenario.play('hero')
//   //    wounds the partner's hero (pod needs `scene`: pass { scene: steelMen.game.scene } or similar); play('needhelp') shows the reinforcement row.
import { SIM, SCENARIO } from '../../config.js';
import { FakeScenario } from './FakeScenario.js';
import { CampaignHud } from './CampaignHud.js';

export const FAKE_CHOICE = { campaignId: 'mercury', missionId: 'M01', difficulty: 'normal' };
const FAKE_PARTNER_JOIN_MS = 1200;
const FAKE_PARTNER_READY_MS = 800;
const FAKE_GUEST_CHOICE_MS = 2000;
const FAKE_START_MS = 500;

/** In-memory stand-in of src/net/CoopSession.js (same surface the UI uses) */
export class FakeCoopSession {
  static async host(opts = {}) { return new FakeCoopSession('host', opts); }
  static async join(code, opts = {}) { const s = new FakeCoopSession('guest', opts); s.code = String(code); return s; }
  static pendingResume() { return null; }

  constructor(role, opts) {
    this.role = role;
    this.code = 'FAKE42';
    this.opts = opts;
    this.state = {
      phase: 'lobby', partner: null, choice: null, ready: { host: false, guest: false }, versionOk: true,
      hostProgress: null, isContinue: !!opts.continueFrom, error: null,
    };
    this.cb = { change: new Set(), start: new Set(), error: new Set() };
    this.timers = new Set();
    this.left = false;
    this.#later(FAKE_PARTNER_JOIN_MS, () => {
      this.state.partner = { name: role === 'host' ? 'Fake Guest' : 'Fake Host', avatarImg: '' };
      this.#emit('change');
      if (role === 'guest') {
        this.#later(FAKE_GUEST_CHOICE_MS, () => {
          this.state.hostProgress = { [FAKE_CHOICE.campaignId]: { unlocked: 2, done: { M01: { difficulty: 'normal' } } } };
          this.state.choice = { ...FAKE_CHOICE };
          this.state.phase = 'briefing';
          this.#emit('change');
        });
      }
    });
  }

  #later(ms, fn) { const id = setTimeout(() => { this.timers.delete(id); if (!this.left) fn(); }, ms); this.timers.add(id); }
  #emit(type, arg) { for (const fn of [...this.cb[type]]) { try { fn(arg); } catch (err) { console.error('[fake coop]', err); } } }
  #on(type, fn) { this.cb[type].add(fn); return () => this.cb[type].delete(fn); }

  onChange(fn) { return this.#on('change', fn); }
  onStart(fn) { return this.#on('start', fn); }
  onError(fn) { return this.#on('error', fn); }

  setHostProgress(p) { this.state.hostProgress = p; }

  setChoice(choice) {
    this.state.choice = choice ?? null;
    this.state.phase = choice ? 'briefing' : 'lobby';
    if (!choice) this.state.ready = { host: false, guest: false };
    this.#emit('change');
  }

  setReady(ready) {
    const mine = this.role;
    const other = mine === 'host' ? 'guest' : 'host';
    this.state.ready[mine] = !!ready;
    this.#emit('change');
    if (ready && this.state.partner && this.role === 'host') {   // the fake guest agrees shortly after
      this.#later(FAKE_PARTNER_READY_MS, () => { this.state.ready[other] = true; this.#emit('change'); });
    }
    if (ready && this.role === 'guest') {                          // the fake host starts a moment after the guest is ready
      this.#later(FAKE_GUEST_CHOICE_MS, () => this.#emit('start', { fake: true, choice: this.state.choice, role: this.role }));
    }
  }

  canStart() {
    if (this.role !== 'host') return 'lobby.error.hostOnly';
    if (!this.state.partner) return 'campaignUi.coop.waitingPartner';
    if (!this.state.choice) return 'campaignUi.coop.pickHint';
    if (!(this.state.ready.host && this.state.ready.guest)) return 'lobby.error.notReady';
    return null;
  }

  start() {
    if (this.canStart()) return Promise.reject(new Error('cannot start'));
    this.state.phase = 'starting';
    this.#emit('change');
    this.#later(FAKE_START_MS, () => this.#emit('start', { fake: true, choice: this.state.choice, role: this.role }));
    return Promise.resolve();
  }

  requestNext(id) { console.info('[fake coop] requestNext', id); }
  requestRetry() { console.info('[fake coop] requestRetry'); }

  leave() {
    this.left = true;
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    for (const set of Object.values(this.cb)) set.clear();
  }
}

/** Replaces CoopSession + transport in a MainMenu that was built with a `coop` option */
export function installFakeCoop(menu) {
  const coop = menu?.campaignMenu?.coopCtl?.coop;
  if (!coop) { console.warn('[fake coop] the menu has no co-op option (MainMenu needs `coop: { createTransport, onStart }`)'); return false; }
  coop.api = FakeCoopSession;
  coop.createTransport = async () => ({ dispose() { /* nothing to close */ } });
  return true;
}

/** FakeScenario (co-op) + CampaignHud with the co-op panel. Returns { scenario, hud, session, dispose } */
export function startFakeCoopHud({ role = 'host', scene = null, parent = document.body } = {}) {
  const scenario = new FakeScenario({ coop: true, campaignId: 'fake', missionId: 'F01' });
  const eco = { ore: 1000, energy: 800 };
  const cmd = SCENARIO?.coop ?? {};
  const state = { needs: false, readyAt: 0 };
  scenario.world = { economy: { amount: (_t, r) => eco[r] ?? 0, canAfford: (_t, c) => eco.ore >= (c?.ore ?? 0) }, heightAt: () => 0 };
  scenario.coopStatus = () => ({
    partner: 1, canGive: true,
    reinforceReadyInTicks: Math.max(0, Math.round((state.readyAt - scenario.simTime()) * SIM.tickRate)),
    reinforceCost: cmd.reinforce?.cost ?? { ore: 600 }, partnerNeedsReinforce: state.needs,
  });
  const play = scenario.play.bind(scenario);
  scenario.play = (name, arg) => {
    if (name === 'needhelp') { state.needs = !state.needs; return; }
    if (name === 'hero' && arg !== 'dead') { scenario.heroes[scenario.heroes.length - 1].state = 'wounded'; scenario.emit('hero', { slot: 'B', state: 'wounded', team: 1, x: 40, z: 25 }); return; }
    play(name, arg);
  };
  const session = new FakeCoopSession(role, {});
  const hud = new CampaignHud({
    parent, scenario, scene, coop: { session, localTeam: 0, partnerTeam: 1, role },
    campaign: { campaignId: 'fake', missionId: 'F01', difficulty: 'normal', nextMissionId: 'F02' },
    submit: (c) => {
      if (c.type === 'scnSkip') scenario.skipVote(c.team);
      else if (c.type === 'scnGive') { eco.ore -= c.ore; eco.energy -= c.energy; console.info('[fake] give', c); }
      else if (c.type === 'scnReinforce') { state.readyAt = scenario.simTime() + (cmd.reinforce?.cooldownSeconds ?? 180); state.needs = false; console.info('[fake] reinforce', c); }
    },
    onCameraLook: (p) => console.info('[fake] camera →', p),
    onMenu: () => console.info('[fake] menu'),
  });
  scenario.on('missionEnd', (e) => setTimeout(() => { if (!hud.disposed) hud.showEnd(e); }, 400));
  const demo = { scenario, hud, session, dispose: () => { hud.dispose(); session.leave(); scenario.dispose(); } };
  window.steelMen ??= {};
  window.steelMen.fakeHud = hud;
  return demo;
}
