// Steel Men – FakeScenario: the UI side of world.scenario (on / off / snapshot / mission / localHeroSlot, DESIGN 4.4) without
// the engine, for developing and testing the campaign UI from the console. Plays scripted events:
//   const m = await import('./src/ui/campaign/FakeScenario.js');
//   const demo = m.startFakeDemo();           // fake scenario + CampaignHud on <body>; steelMen.fakeScenario / steelMen.fakeHud
//   steelMen.fakeScenario.play('dialog');     // play() without a name lists the scenes
// Dev texts live under `fake.*` keys, added to LANGUAGES at runtime (not in the i18n files). Never use ids of a real campaign
// with startFakeDemo – a victory would write progress to localStorage (`campaignId: 'fake'` is not open, so the
// `campaignUi.notOpen` path is tested; pass { campaignId: 'mercury', missionId: 'M01' } on purpose to test the recorded path).
import { t, LANGUAGES } from '../../i18n/i18n.js';
import { CampaignHud } from './CampaignHud.js';

const DEV_TEXTS = {
  cs: {
    'fake.title': 'Zkušební mise', 'fake.briefing': 'Vývojová mise bez enginu.',
    'fake.obj.eco': 'Postav továrnu a konvertor', 'fake.obj.waves': 'Odraž tři vlny', 'fake.obj.velin': 'Znič velitelství inspekce',
    'fake.obj.side': 'Najdi skrýš zásob', 'fake.obj.civ': 'Nedovol, aby zahynuli civilisté',
    'fake.timer.wave': 'Další vlna', 'fake.timer.hold': 'Držet pozici',
    'fake.dlg.d1': 'Hlásím pohyb u hranice, veliteli. Inspekce je na cestě.',
    'fake.dlg.d2': 'Rozumím. Postavte obranu, než dorazí. Nemáme času nazbyt.',
    'fake.dlg.d3': 'Jsem s tebou, Iljo. Kryju ti záda od severu.',
    'fake.dlg.d4': 'Tady velitel Země. Vaše činnost na Merkuru je ukončena. Složte zbraně.',
    'fake.dlg.d5': 'Dlouhá replika pro zkoušku zalamování textu: vlny postupují od západu a jihu, konvertory nesmějí zůstat bez ochrany, jinak přijdeme o energii na celou noc a s ní i o obranu základny.',
    'fake.hint.1': 'Tip: klikni pravým tlačítkem na rudu a vyšli těžební vůz.', 'fake.hint.2': 'Nový cíl: znič velitelství inspekce.',
  },
  en: {
    'fake.title': 'Test mission', 'fake.briefing': 'A development mission without the engine.',
    'fake.obj.eco': 'Build a factory and a converter', 'fake.obj.waves': 'Repel three waves', 'fake.obj.velin': 'Destroy the inspection headquarters',
    'fake.obj.side': 'Find the supply cache', 'fake.obj.civ': 'Do not let the civilians die',
    'fake.timer.wave': 'Next wave', 'fake.timer.hold': 'Hold the position',
    'fake.dlg.d1': 'Movement at the border, commander. The inspection is on its way.',
    'fake.dlg.d2': 'Understood. Set up a defence before they arrive. We have no time to spare.',
    'fake.dlg.d3': 'I am with you, Ilja. I have your back from the north.',
    'fake.dlg.d4': 'This is the Earth commander. Your activity on Mercury is over. Lay down your arms.',
    'fake.dlg.d5': 'A long line to test text wrapping: waves advance from the west and the south, the converters must not be left unguarded, or we lose power for the whole night and the base defence with it.',
    'fake.hint.1': 'Tip: right-click an ore field to send a drill truck.', 'fake.hint.2': 'New objective: destroy the inspection headquarters.',
  },
};
const SCENES = ['dialog', 'objectives', 'timer', 'hint', 'look', 'hero', 'skipvotes', 'victory', 'defeat', 'all', 'reset'];
const DEFAULT_LINE_S = 4;          // length of a dialog line when the scene gives none
const FAKE_TEAMS = { solo: [0], coop: [0, 1] };
const OBJ = { marker: { x: 120, z: -80 }, civMarker: { x: -60, z: 40 } };

function registerTexts() {
  for (const lang of Object.keys(DEV_TEXTS)) Object.assign((LANGUAGES[lang] ??= {}), DEV_TEXTS[lang]);}

export class FakeScenario {
  /** @param {{ missionId?: string, campaignId?: string, coop?: boolean, expose?: boolean }} [opts] */
  constructor({ missionId = 'F01', campaignId = 'fake', coop = false, expose = true } = {}) {
    registerTexts();
    this.missionId = missionId;
    this.campaignId = campaignId;
    this.coop = !!coop;
    this.humanTeams = coop ? FAKE_TEAMS.coop : FAKE_TEAMS.solo;
    this.listeners = new Map();
    this.timeouts = new Set();
    this.silent = false;
    this.mission = { id: missionId, titleKey: 'fake.title', briefingKey: 'fake.briefing', briefingDialog: [], sides: [], map: 'FAKE' };
    this.#init();
    if (expose && typeof window !== 'undefined') { window.steelMen ??= {}; window.steelMen.fakeScenario = this; }
  }

  #init() {
    this.stop();
    this.objectives = [
      { id: 'eco', kind: 'main', state: 'active', textKey: 'fake.obj.eco', progress: { n: 0, total: 2 }, marker: null },
      { id: 'waves', kind: 'main', state: 'hidden', textKey: 'fake.obj.waves', progress: { n: 0, total: 3 }, marker: null },
      { id: 'velin', kind: 'main', state: 'hidden', textKey: 'fake.obj.velin', progress: null, marker: { ...OBJ.marker } },
      { id: 'side', kind: 'side', state: 'active', textKey: 'fake.obj.side', progress: null, marker: null },
      { id: 'civ', kind: 'bonus', state: 'active', textKey: 'fake.obj.civ', progress: null, marker: { ...OBJ.civMarker } },
    ];
    this.timers = [{ id: 'nextWave', running: false, expired: false, visible: true, labelKey: 'fake.timer.wave', left: 45, endAt: 0 }];
    this.heroes = [{ slot: 'A', team: 0, state: 'alive', character: 'ilja', eid: 1 }];
    if (this.coop) this.heroes.push({ slot: 'B', team: 1, state: 'alive', character: 'mira', eid: 2 });
    this.dlg = { queue: [], current: null, endAt: 0, votes: [] };
    this.outcome = null;
  }

  // ---------- API of world.scenario for the UI ----------
  on(type, fn) {
    let list = this.listeners.get(type);
    if (!list) this.listeners.set(type, list = []);
    if (!list.includes(fn)) list.push(fn);
  }

  off(type, fn) {
    const list = this.listeners.get(type);
    const i = list ? list.indexOf(fn) : -1;
    if (i >= 0) list.splice(i, 1);
  }

  emit(type, payload) {
    if (this.silent) return;
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      try { fn(payload); } catch (err) { console.error(`[fake scenario] listener ${type} failed`, err); }
    }
  }

  localHeroSlot(team) { return this.heroes.find((h) => h.team === team)?.slot ?? null; }

  /** Clock in seconds for the countdowns of MissionTimers (here: wall clock) */
  simTime() { return performance.now() / 1000; }

  snapshot() {
    const now = this.simTime();
    return {
      missionId: this.missionId, campaignId: this.campaignId, coop: this.coop,
      objectives: this.objectives.map((o) => ({ ...o, progress: o.progress ? { ...o.progress } : null, marker: o.marker ? { ...o.marker } : null })),
      timers: this.timers.map((x) => ({
        id: x.id, running: x.running, expired: x.expired, visible: x.visible, labelKey: x.labelKey,
        secondsLeft: x.running ? Math.max(0, x.endAt - now) : x.left,
      })),
      dialog: this.dlg.current ? { ...this.#payload(this.dlg.current), secondsLeft: Math.max(0, this.dlg.endAt - now) } : null,
      heroes: this.heroes.map((h) => ({ ...h })),
      outcome: this.outcome ? { ...this.outcome } : null,
    };
  }

  /** scnSkip: like the engine – solo one vote ends the sequence, coop needs every human team */
  skipVote(team) {    if (!this.dlg.current || !this.humanTeams.includes(team) || this.outcome) return;
    if (!this.dlg.votes.includes(team)) this.dlg.votes.push(team);
    const needed = this.humanTeams.length;
    this.emit('skipVotes', { teams: [...this.dlg.votes], needed });
    if (this.dlg.votes.length >= needed) { this.dlg.queue.length = 0; this.#nextLine(); }
  }

  // ---------- scripted scenes ----------
  /** play('dialog' | 'objectives' | 'timer' [seconds] | 'hint' | 'look' | 'hero' [state] | 'skipvotes' | 'victory' | 'defeat' [reason] | 'all' | 'reset') */
  play(name, arg) {
    switch (name) {
      case 'dialog': this.#dialog(); break;
      case 'objectives': this.#objectives(); break;
      case 'timer': this.#timer(Number(arg) > 0 ? Number(arg) : 20); break;
      case 'hint': this.#hint(); break;
      case 'look': this.emit('cameraLook', { x: OBJ.marker.x, z: OBJ.marker.z, teams: null }); break;
      case 'hero': this.#hero(arg === 'dead' ? 'dead' : 'wounded'); break;
      case 'skipvotes': this.#skipVotes(); break;
      case 'victory': this.#end('victory', arg ?? 'victory'); break;
      case 'defeat': this.#end('defeat', arg ?? 'heroDead'); break;
      case 'all': this.#all(); break;
      case 'reset': this.reset(); break;      default: console.info(`[fake scenario] scenes: ${SCENES.join(', ')}`); break;
    }
    return this;
  }

  /** Back to the initial state (the HUD must attach() again) */
  reset() { this.#init(); return this; }

  stop() {
    for (const id of this.timeouts) clearTimeout(id);
    this.timeouts.clear();
  }

  #later(ms, fn) {
    const id = setTimeout(() => { this.timeouts.delete(id); fn(); }, ms);
    this.timeouts.add(id);
  }

  #payload(line) {
    return { line: line.id, speaker: line.speaker, textKey: `fake.dlg.${line.id}`, portrait: null, seconds: line.seconds, skippable: true };
  }

  #queueLines(lines) {
    for (const l of lines) this.dlg.queue.push({ seconds: DEFAULT_LINE_S, ...l });
    if (!this.dlg.current) this.#nextLine();
  }

  #nextLine() {
    const line = this.dlg.queue.shift();
    if (this.dlg.timer) { clearTimeout(this.dlg.timer); this.timeouts.delete(this.dlg.timer); this.dlg.timer = 0; }
    if (!line) {
      this.dlg.current = null; this.dlg.votes = [];
      this.emit('dialogEnd', null);
      return;
    }
    this.dlg.current = line;
    this.dlg.endAt = this.simTime() + line.seconds;
    this.emit('dialogLine', this.#payload(line));
    this.dlg.timer = setTimeout(() => { this.timeouts.delete(this.dlg.timer); this.dlg.timer = 0; this.#nextLine(); }, line.seconds * 1000);
    this.timeouts.add(this.dlg.timer);
  }

  #dialog() {
    const lines = [{ id: 'd1', speaker: 'dispatcher', seconds: 5 }, { id: 'd2', speaker: 'ilja', seconds: 5 }];
    if (this.coop) lines.push({ id: 'd3', speaker: 'mira', seconds: 5 });
    lines.push({ id: 'd4', speaker: 'earthCommander', seconds: 6 }, { id: 'd5', speaker: 'dispatcher', seconds: 8 });
    this.#queueLines(lines);
  }

  #objectiveState(id, state, progress) {
    const o = this.objectives.find((x) => x.id === id);
    if (!o) return;
    if (state) o.state = state;
    if (progress != null && o.progress) o.progress.n = progress;
    if (state === 'done' && o.progress) o.progress.n = o.progress.total;
    this.emit('objective', { id, state: o.state, kind: o.kind, textKey: o.textKey, progress: o.progress ? { ...o.progress } : null });
  }

  #objectives() {
    this.#objectiveState('eco', 'active', 1);
    this.#later(1500, () => this.#objectiveState('eco', 'done'));
    this.#later(1700, () => this.#objectiveState('waves', 'active', 0));
    for (let n = 1; n <= 3; n++) this.#later(2500 + n * 1500, () => this.#objectiveState('waves', n === 3 ? 'done' : 'active', n));
    this.#later(7500, () => this.#objectiveState('velin', 'active'));
    this.#later(9000, () => this.#objectiveState('civ', 'failed'));
    this.#later(10500, () => this.#objectiveState('side', 'done'));
  }

  #timer(seconds) {
    const x = this.timers[0];
    x.running = true; x.expired = false; x.left = seconds; x.endAt = this.simTime() + seconds;
    this.emit('timer', { id: x.id, op: 'start', secondsLeft: seconds, labelKey: x.labelKey, visible: true });
    this.#later(seconds * 1000, () => {
      x.running = false; x.expired = true; x.left = 0;
      this.emit('timer', { id: x.id, op: 'expired', secondsLeft: 0, labelKey: x.labelKey, visible: true });
    });
  }

  #hint() {
    this.emit('hint', { textKey: 'fake.hint.1', seconds: 5 });
    this.#later(6500, () => this.emit('hint', { textKey: 'fake.hint.2', seconds: 4 }));
  }

  #hero(state) {
    const h = this.coop ? this.heroes[this.heroes.length - 1] : this.heroes[0];
    h.state = state;
    this.emit('hero', { slot: h.slot, state, team: h.team });
  }

  #skipVotes() {
    if (!this.dlg.current) this.#dialog();
    if (this.coop) this.#later(1500, () => this.skipVote(1)); // the partner votes first
  }

  #end(outcome, reason) {
    if (this.outcome) return;
    this.outcome = { outcome, reason };
    this.dlg.queue.length = 0;
    this.dlg.current = null;
    this.emit('missionEnd', { outcome, reason });
  }

  #all() {
    this.#objectives();
    this.#timer(30);
    this.#later(800, () => this.#dialog());
    this.#later(3000, () => this.#hint());
  }

  dispose() {
    this.stop();
    this.listeners.clear();
    if (typeof window !== 'undefined' && window.steelMen?.fakeScenario === this) delete window.steelMen.fakeScenario;
  }
}

/**
 * Fake scenario + CampaignHud on a page (menu or game running or not): the whole in-game UI without the engine.
 * `scnSkip` is routed to the fake scenario. Returns { scenario, hud, dispose }.
 * @param {{ coop?: boolean, parent?: HTMLElement, team?: number, campaignId?: string, missionId?: string, difficulty?: string,
 *           nextMissionId?: string|null }} [opts]
 */
export function startFakeDemo({ coop = false, parent = document.body, team = 0, campaignId = 'fake', missionId = 'F01', difficulty = 'normal',
  nextMissionId = 'F02' } = {}) {
  const scenario = new FakeScenario({ coop, campaignId, missionId });
  const demo = { scenario, hud: null, dispose: null };
  const hud = new CampaignHud({
    parent, scenario, team, campaign: { campaignId, missionId, difficulty, nextMissionId },
    submit: (cmd) => { if (cmd.type === 'scnSkip') scenario.skipVote(cmd.team); else console.info('[fake] command', cmd); },
    onCameraLook: (p) => console.info('[fake] camera → ', p),
    onNext: (id) => { console.info('[fake] next mission', id); demo.dispose(); },
    onRetry: () => { console.info('[fake] retry'); scenario.reset(); hud.attach(scenario); },
    onMenu: () => { console.info('[fake] menu'); demo.dispose(); },
  });
  // like main.js: the end screen comes when the match ends (here shortly after the event)
  scenario.on('missionEnd', (e) => setTimeout(() => { if (!hud.disposed) hud.showEnd(e); }, 400));
  demo.hud = hud;
  demo.dispose = () => { hud.dispose(); scenario.dispose(); if (window.steelMen?.fakeHud === hud) delete window.steelMen.fakeHud; };
  window.steelMen ??= {};
  window.steelMen.fakeHud = hud;
  return demo;
}
