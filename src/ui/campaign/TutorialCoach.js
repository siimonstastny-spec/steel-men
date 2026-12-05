// Steel Men – [UPR2b] tutorial guide of a campaign mission (docs/campaign/tutorial-m01.md, docs/notes/upr2b-tutorial-coach.md).
// UI only, a pure READER: it never submits commands, never writes to the world or the network. In co-op every client runs its
// own guide over its own units (local team); after a reconnect / restore the step state is derived again from the game.
// Turned on when world.scenario.tutorial holds a tutorial id (W7); the steps are data: data/campaign/tutorials/<id>.json.
//   const coach = new TutorialCoach({ world, input, commandBus, hud, markers });
//   coach.update(dt);   // every frame (render loop): markers animation, step checks at settings.checkHz
//   coach.skipStep();   // "Skip step": only the current step, the guide goes on with the next one
//   coach.cancel();     // "Cancel tutorial": guide off for this mission and, through the profile, the later ones too
//   coach.skip();       // guide off for this mission only (local, nothing saved)
//   coach.dispose();
// Reads: world.scenario (tutorial, points, objectives, triggers.firedCount, flags, counters, zones, deadCount, ended), input.selection /
// input.groups, world.vehicles / mechs / crews / structures / economy (deposits, amount, parts, energyFlow) / research (isDone),
// mined amount (scenario conditions minedAmount), match statistics (getStats: produced), commandBus.onExecuted (own team only),
// hud.dialog.visible. Condition and step format: docs/notes/upr2e-p1.md.
import { KEYBINDINGS, SIM, TUTORIAL } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { keyLabel } from '../SettingsKeybindings.js';
import { setUiHighlight } from '../tutorialHighlight.js';
import { TutorialMarkers } from './TutorialMarkers.js'; // static zoneOf only
import { CampaignVoice } from '../../audio/CampaignVoice.js';
import { localTeam } from '../../core/LocalPlayer.js';
import { cancelTutorials } from '../../core/Profile.js';
import { minedAmount } from '../../game/scenario/conditions.js'; // read only: ore really mined (not the converter income)

// Defaults of data `settings` (every tutorial file should set its own; docs/notes/upr2b-tutorial-coach.md)
const SETTINGS_FALLBACK = Object.freeze({
  startDelaySeconds: 2, waitForDialog: true, idleSeconds: 45, highlightSeconds: 15, checkHz: 4,
  lineGapSeconds: 1, optionalSeconds: 25, tipSeconds: 25, doneSeconds: 10,
});
const LINE_FALLBACK_S = 4;           // guide line without `seconds`
const POINT_FALLBACK_R = 14;         // marked point without radius (world units)
const STEP_OPEN = 0, STEP_DONE = 1, STEP_EXPIRED = 2; // doneSteps values
const GROUP_PREFIX = 'controlGroup'; // keys: "controlGroup<n>" = group modifier + key of group n
const ROLE_VARIANT = { host: 'coopA', guest: 'coopB' };
const EMPTY = Object.freeze([]);
const CMD_LOG_SIZE = TUTORIAL.cmdLogSize; // ring of own executed commands the conditions count (only types a condition names)
const TAG_PREFIX = 'tag:';           // scenario reference of a unit tag (condition `destroyed`)
const KIND_LIST = Object.freeze({ mech: 'mechs', vehicle: 'vehicles', crew: 'crews', structure: 'structures' }); // `kind` → world list
const MOBILE_KINDS = Object.freeze(['mech', 'vehicle', 'crew']); // default of `units` (structures: condition `structures`)
const SHAPES_NONE = Object.freeze({ zones: null, points: null });

const fileCache = new Map();         // tutorial id -> Promise<object|null>
function fetchTutorial(id) {
  let p = fileCache.get(id);
  if (!p) {
    const url = `${TUTORIAL.dataUrl}${id}.json`;
    p = fetch(url).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .catch((err) => { console.warn(`[TutorialCoach] ${url}:`, err?.message ?? err); fileCache.delete(id); return null; });
    fileCache.set(id, p);
  }
  return p;
}

const alive = (u) => u && !u.dead && !u.destroyed && !u.removed;

/** Some own live unit of `of` (null = any) within √r2 of p */
function nearIn(list, of, team, p, r2) {
  if (!list) return false;
  for (let i = 0; i < list.length; i++) {
    const u = list[i];
    if (!alive(u) || u.team !== team || (of && !of.includes(u.unitId))) continue;
    const dx = u.position.x - p.x, dz = u.position.z - p.z;
    if (dx * dx + dz * dz <= r2) return true;
  }
  return false;
}

/** Appends the own live units of `of` (null = any; `hero` = only the mission hero) to out */
function collectOwn(list, of, team, out, hero = false) {
  if (!list) return;
  for (let i = 0; i < list.length; i++) {
    const u = list[i];
    if (alive(u) && !u.inside && u.team === team && (!of || of.includes(u.unitId)) && (!hero || isHero(u))) out.push(u); // crews inside a mech / bay are hidden
  }
}

/** Kind of a unit by its flags (crews have none) */
const kindOf = (u) => (u.isMech ? 'mech' : u.isVehicle ? 'vehicle' : u.isStructure ? 'structure' : 'crew');

/** Mission hero (a crew of one placed by the mission, also while it sits in a mech) */
const isHero = (u) => !!(u.scnHero || u.isHero || u.crew?.scnHero);

/** `kind` of a condition (string | string[] | undefined = any) allows kind k */
function kindAllows(kind, k) {
  if (kind == null) return true;
  return Array.isArray(kind) ? kind.includes(k) : kind === k;
}

/** Condition value test: `want` array = any of, else equal */
const sameValue = (have, want) => (Array.isArray(want) ? want.includes(have) : have === want);

/** Comparison of a number with atLeast / atMost / eq (any of them); none given → `value >= def` */
function compare(value, c, def = 1) {
  if (c.atLeast == null && c.atMost == null && c.eq == null) return value >= def;
  return !((c.atLeast != null && value < c.atLeast) || (c.atMost != null && value > c.atMost) || (c.eq != null && value !== c.eq));
}

const keyPaths = new Map(); // "loadout.legs" -> ['loadout', 'legs'] (split once)
/** Field of a command; dotted keys reach into nested objects. No allocation after the first use of a key. */
function fieldOf(obj, key) {
  let parts = keyPaths.get(key);
  if (!parts) keyPaths.set(key, parts = key.split('.'));
  let v = obj;
  for (let i = 0; i < parts.length && v != null; i++) v = v[parts[i]];
  return v;
}

const tagRefs = new Map(); // tag -> 'tag:<tag>'
const tagRef = (tag) => {
  let r = tagRefs.get(tag);
  if (!r) tagRefs.set(tag, r = tag.startsWith(TAG_PREFIX) ? tag : `${TAG_PREFIX}${tag}`);
  return r;
};

/** Does the command satisfy `kind` (queueUnit kind), `match` (field equals / any of) and `contains` (string field contains)? */
function commandMatches(cmd, c) {
  if (c.kind && cmd.kind !== c.kind) return false;
  if (c.match) for (const k in c.match) if (!sameValue(fieldOf(cmd, k), c.match[k])) return false;
  if (c.contains) {
    for (const k in c.contains) {
      const v = fieldOf(cmd, k);
      const w = c.contains[k];
      if (typeof v !== 'string' || !containsAny(v, w)) return false;
    }
  }
  return true;
}

/** String v contains w (string) or any string of w (array) */
function containsAny(v, w) {
  if (!Array.isArray(w)) return v.includes(w);
  for (let i = 0; i < w.length; i++) if (v.includes(w[i])) return true;
  return false;
}

/** Collects the types of every `command` condition of a step (only those are logged) */
function collectCommandTypes(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const n of node) collectCommandTypes(n, out); return; }
  if (node.type === 'command' && Array.isArray(node.types)) for (const ty of node.types) out.add(ty);
  for (const k in node) collectCommandTypes(node[k], out);
}

export class TutorialCoach {
  /**
   * @param {object} opts
   * @param {object} opts.world
   * @param {object} opts.input  CommandInput (selection, groups) – read only
   * @param {object} opts.commandBus  only onExecuted (read)
   * @param {object} opts.hud  CampaignHud: setCoachHint / pulseCoachHint, dialog.visible, characters, campaign, outcome
   * @param {object|null} [opts.markers]  TutorialMarkers { setUnits, setPoint, clear, update, dispose } (W9)
   * @param {boolean} [opts.ownsMarkers=true]  dispose() also disposes the markers
   * @param {() => number} [opts.team]  local team (default LocalPlayer.localTeam)
   * @param {'host'|'guest'|null|(() => string|null)} [opts.role]  co-op role → text variants coopA (host) / coopB (guest)
   * @param {() => object|null} [opts.getStats]  MatchStats of the running match (default window.steelMen.game.match.stats)
   * @param {(ids: string[]|null) => void} [opts.highlight]  menu cell highlight (default tutorialHighlight.setUiHighlight)
   * @param {() => void} [opts.onSkip]  called after the guide was turned off (skip() or cancel())
   * @param {() => void} [opts.onCancel]  "Cancel tutorial" (default Profile.cancelTutorials: off in later missions too)
   */
  constructor({ world, input, commandBus, hud, markers = null, ownsMarkers = true, team = localTeam, role = null,
    getStats = null, highlight = setUiHighlight, onSkip = null, onCancel = cancelTutorials } = {}) {
    this.world = world;
    this.input = input;
    this.hud = hud;
    this.markers = markers;
    this.ownsMarkers = ownsMarkers;
    this.team = team;
    this.role = role;
    this.getStats = getStats;
    this.highlight = highlight;
    this.onSkip = onSkip;
    this.onCancel = onCancel;
    this.voice = new CampaignVoice(); // own instance: never cuts the mission's dialogue playing in the HUD
    this.disposed = false;
    this.skipped = false;
    // bound once (no closures per frame / per render)
    this.textFn = () => this.#text();
    this.lineFn = () => this.#lineText();
    this.skipStepFn = () => this.skipStep();
    this.cancelFn = () => this.cancel();
    this.stockSum = 0;
    this.stockAddFn = (n) => { this.stockSum += n; };
    this.offExec = commandBus?.onExecuted?.((cmd) => this.#onCommand(cmd)) ?? null;
    this.unitsA = [];                // marker units shown (reused buffers, swapped)
    this.unitsB = [];
    this.lineQueue = [];             // { line, step } waiting for a free moment
    this.seenTypes = new Set();      // own executed command types (this session)
    this.seenQueueKinds = new Set(); // kinds of own executed queueUnit commands
    this.watchTypes = new Set();     // command types some condition counts (logged in the ring below)
    this.logCmd = new Array(CMD_LOG_SIZE).fill(null); // ring: own executed commands of watchTypes (references, not copies)
    this.logAt = new Float64Array(CMD_LOG_SIZE);      // … and the guide clock when each ran
    this.logHead = 0;                // next slot to write
    this.logLen = 0;
    this.enteredAt = null;           // Float64Array: guide clock of the first entry into each step (-1 = never) – `sinceStep`
    this.hlMerged = null;            // per step: highlight merged with the role variant (cached; the role does not change in a mission)
    this.shapes = null;              // per step: resolved highlight zones / points (cached, geometry does not change)
    this.entA = [];                  // highlighted entities (reused buffers, swapped)
    this.entB = [];
    this.playedLines = new Set();
    this.scenario = undefined;
    this.wantedId = null;
    this.#reset();
  }

  /** Every frame. Nothing is allocated here (the step checks run at settings.checkHz, also allocation-free). */
  update(dt) {
    if (this.disposed) return;
    this.markers?.update?.(dt);
    if (this.skipped || !this.#bind() || !this.def || this.finished) return;
    const sc = this.scenario;
    if (sc.ended || this.hud?.outcome) { this.#shutdown(); return; }
    if (this.world.paused === true) {
      if (!this.wasPaused) this.voice.stop();
      this.wasPaused = true;
      return;
    }
    this.wasPaused = false;
    // the simulation has not started yet (briefing / "READY" screen, co-op countdown: tick 0): no clock, no first step, no line
    if (!(this.world.tick > 0)) return;
    const s = this.settings;
    this.clock += dt;
    this.stepTime += dt;
    this.idle += dt;
    this.checkAcc += dt;
    if (this.checkAcc >= 1 / s.checkHz) { this.checkAcc = 0; this.#evaluate(); }
    if (this.finished) return;
    if (this.markersOn) {
      this.markersLeft -= dt;
      if (this.markersLeft <= 0) this.#showMarkers(false);
    }
    if (this.current >= 0 && this.idle >= s.idleSeconds) { // nothing happened: blink the step again (never an extra sound)
      this.idle = 0;
      this.#showMarkers(true);
      this.highlight?.(null);
      this.highlight?.(this.#hl(this.current)?.ui ?? null);
      this.hud?.pulseCoachHint?.();
    }
    this.#pumpLines(dt);
    if (this.doneLeft > 0) {
      this.doneLeft -= dt;
      if (this.doneLeft <= 0) this.#shutdown();
    }
  }

  /** "Skip step": the current step counts as passed, the guide goes on with the next open one (local only) */
  skipStep() {
    if (!this.active || this.current < 0 || this.showingDone) return;
    const i = this.current;
    this.doneSteps[i] = STEP_EXPIRED;
    if (this.subtitle && this.subtitle === this.def.steps[i].line) { this.voice.stop(); this.subtitle = null; this.lineLeft = 0; }
    this.#evaluate();
  }

  /** "Cancel tutorial": guide off for the rest of this mission and, through the profile, in later missions until the player
   *  switches it on in a briefing. The running mission (wave timing = start setting of the simulation) does not change. */
  cancel() {
    if (this.disposed || this.skipped) return;
    try { this.onCancel?.(); } catch (err) { console.warn('[TutorialCoach] cancel', err); }
    this.skip();
  }

  /** Turns this client's guide off for the rest of the mission (nothing else changes, nothing saved) */
  skip() {
    if (this.disposed || this.skipped) return;
    this.skipped = true;
    this.#clearOutput();
    this.onSkip?.();
  }

  /** True while the guide shows steps (loaded, started, not finished / skipped) */
  get active() { return !this.disposed && !this.skipped && !this.finished && this.started && !!this.def; }

  dispose() {
    if (this.disposed) return;
    this.#clearOutput();
    this.disposed = true;
    this.offExec?.();
    this.offExec = null;
    this.voice.dispose();
    if (this.ownsMarkers) this.markers?.dispose?.();
    this.markers = null;
    this.unitsA.length = this.unitsB.length = this.entA.length = this.entB.length = this.lineQueue.length = 0;
    this.#clearLog();
    this.world = this.input = this.hud = this.scenario = null;
  }

  // ---------- binding / state ----------

  /** Follows world.scenario (replaced by a restore) and its tutorial id; loads the steps. @returns {boolean} tutorial wanted */
  #bind() {
    const sc = this.world?.scenario ?? null;
    const id = sc?.tutorial ?? null;
    if (sc !== this.scenario || id !== this.wantedId) {
      this.scenario = sc;
      this.wantedId = id;
      this.#clearOutput();
      this.#reset();
      if (id) this.#load(id);
    }
    return !!sc && !!id;
  }

  #reset() {
    this.def = null;
    this.settings = SETTINGS_FALLBACK;
    this.doneSteps = null;
    this.stepPoints = null;
    this.current = -1;
    this.started = false;
    this.finished = false;
    this.clock = this.stepTime = this.idle = this.checkAcc = 0;
    this.markersOn = false;
    this.markersLeft = 0;
    this.point = null;
    this.waiting = false;
    this.wasPaused = false;
    this.subtitle = null;
    this.subLeft = 0;
    this.lineLeft = 0;
    this.doneLeft = 0;
    this.showingDone = false;
    this.lastSelLen = -1;
    this.lastSel0 = null;
    this.lineQueue.length = 0;
    this.seenTypes.clear();
    this.seenQueueKinds.clear();
    this.watchTypes.clear();
    this.#clearLog();
    this.enteredAt = null;
    this.hlMerged = null;
    this.shapes = null;
    this.entA.length = this.entB.length = 0;
    this.playedLines.clear();
    this.loadToken = (this.loadToken ?? 0) + 1;
  }

  #clearLog() {
    this.logCmd.fill(null);
    this.logHead = this.logLen = 0;
  }

  #load(id) {
    const tk = this.loadToken;
    fetchTutorial(id).then((def) => {
      if (this.disposed || tk !== this.loadToken || !def || !Array.isArray(def.steps)) return;
      this.def = def;
      this.settings = { ...SETTINGS_FALLBACK, ...(def.settings ?? {}) };
      this.doneSteps = new Uint8Array(def.steps.length);
      this.stepPoints = new Array(def.steps.length).fill(null);
      this.enteredAt = new Float64Array(def.steps.length).fill(-1);
      this.shapes = new Array(def.steps.length).fill(null);
      this.hlMerged = new Array(def.steps.length).fill(null);
      collectCommandTypes(def.steps, this.watchTypes);
      const v = this.#voiceIds();
      if (v.campaign && v.mission) this.voice.load(v.campaign, v.mission);
    });
  }

  #voiceIds() {
    const v = this.def?.voice ?? {};
    return { campaign: v.campaign ?? this.hud?.campaign?.campaignId ?? null, mission: v.mission ?? this.hud?.campaign?.missionId ?? null };
  }

  #teamNow() { return typeof this.team === 'function' ? this.team() : this.team; }

  #roleNow() { return typeof this.role === 'function' ? this.role() : this.role; }

  #dialogActive() { return this.hud?.dialog?.visible === true; }

  // ---------- step logic (settings.checkHz) ----------

  #evaluate() {
    const steps = this.def.steps;
    const done = this.doneSteps;
    const s = this.settings;
    // activity resets the idle clock: a changed selection counts like an own command
    const sel = this.input?.selection ?? EMPTY;
    if (sel.length !== this.lastSelLen || sel[0] !== this.lastSel0) {
      this.lastSelLen = sel.length;
      this.lastSel0 = sel[0] ?? null;
      this.idle = 0;
    }
    // every step is checked all the time (any order): what the player already did is never asked again
    let lastDone = -1;
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      if (done[i] === STEP_OPEN && this.#cond(st.done, st.point ? this.#pointOf(i) : null, i)) {
        done[i] = STEP_DONE;
        if (this.started && st.doneLine) this.#queueLine(st.doneLine, -1);
      }
      if (done[i] === STEP_DONE && !st.optional && !st.tip) lastDone = i;
    }
    for (let i = 0; i < lastDone; i++) if (done[i] === STEP_OPEN && steps[i].impliedByLater) done[i] = STEP_DONE;

    if (!this.started) {
      if (this.clock < s.startDelaySeconds || (s.waitForDialog && this.#dialogActive())) return;
      this.started = true;
    }
    if (this.showingDone) return;
    // optional step / tip shown long enough: let it go
    if (this.current >= 0 && done[this.current] === STEP_OPEN) {
      const cs = steps[this.current];
      if ((cs.tip && this.stepTime >= (cs.tipSeconds ?? s.tipSeconds)) || (cs.optional && this.stepTime >= s.optionalSeconds)) done[this.current] = STEP_EXPIRED;
    }
    // the first open step whose moment (`when`) has come; a tip only when no regular step is ready (tips block nothing)
    let next = -1;
    let nextTip = -1;
    let open = false;
    for (let i = 0; i < steps.length && next < 0; i++) {
      if (done[i] !== STEP_OPEN) continue;
      open = true;
      if (steps[i].when && !this.#cond(steps[i].when)) continue; // waits for its moment, a later step may go first
      if (steps[i].tip) { if (nextTip < 0 || i === this.current) nextTip = i; continue; } // the tip on screen stays
      next = i;
    }
    if (next < 0) next = nextTip;
    if (!open) { this.#finish(); return; }
    if (next !== this.current) { this.#enter(next); return; }
    if (next < 0) return;
    const st = steps[next];
    const waiting = !!st.wait && this.#cond(st.wait, null, next);
    if (waiting !== this.waiting) { this.waiting = waiting; this.#paintHint(false); }
    if (this.markersOn) { const h = this.#hl(next); this.#refreshUnits(h); this.#refreshEntities(h); }
  }

  /** Makes step `i` the current one (-1 = nothing to show now) */
  #enter(i) {
    const prev = this.current;
    if (prev >= 0 && prev !== i && this.def.steps[prev].tip && this.doneSteps[prev] === STEP_OPEN) this.doneSteps[prev] = STEP_EXPIRED; // a tip is shown once
    this.current = i;
    this.stepTime = 0;
    this.idle = 0;
    this.waiting = false;
    const st = i >= 0 ? this.def.steps[i] : null;
    if (i >= 0 && this.enteredAt[i] < 0) this.enteredAt[i] = this.clock; // `sinceStep` counts from the first entry
    this.point = st?.point ? this.#pointOf(i) : null;
    for (let k = this.lineQueue.length - 1; k >= 0; k--) { // lines of steps already passed are stale
      const q = this.lineQueue[k];
      if (q.step >= 0 && q.step !== i) this.lineQueue.splice(k, 1);
    }
    if (!st) { this.highlight?.(null); this.#showMarkers(false); this.#paintHint(false); return; }
    this.waiting = !!st.wait && this.#cond(st.wait, null, i);
    this.highlight?.(this.#hl(i)?.ui ?? null);
    this.#showMarkers(true);
    if (st.line) this.#queueLine(st.line, i);
    this.#paintHint(true);
  }

  #finish() {
    if (this.showingDone) return;
    this.showingDone = true;
    this.current = -1;
    this.highlight?.(null);
    this.#showMarkers(false);
    if (!this.def.doneKey) { this.#shutdown(); return; } // no closing text: nothing more to show
    if (this.def.doneLine) this.#queueLine(this.def.doneLine, -1);
    this.doneLeft = this.settings.doneSeconds;
    this.#paintHint(true);
  }

  /** Guide over (all steps done or mission end): output off, nothing else changes */
  #shutdown() {
    this.finished = true;
    this.#clearOutput();
  }

  #clearOutput() {
    this.voice?.stop();
    this.highlight?.(null);
    this.markers?.clear?.();
    this.markersOn = false;
    this.unitsA.length = 0;
    this.subtitle = null;
    this.lineQueue.length = 0;
    this.hud?.setCoachHint?.(null);
  }

  // ---------- conditions (read only, no allocation) ----------

  /**
   * pt = marked point of the step the condition belongs to (`near`), null = none;
   * si = index of that step (`command.sinceStep`), -1 = none (`when`: sinceStep is then ignored)
   */
  #cond(c, pt = null, si = -1) {
    if (!c) return false;
    if (c.any) { for (let i = 0; i < c.any.length; i++) if (this.#cond(c.any[i], pt, si)) return true; return false; }
    if (c.all) { for (let i = 0; i < c.all.length; i++) if (!this.#cond(c.all[i], pt, si)) return false; return c.all.length > 0; }
    if (c.not) return !this.#cond(c.not, pt, si);
    const team = this.#teamNow();
    switch (c.type) {
      case 'selected': return this.#countSelected(c, team) >= (c.atLeast ?? 1);
      case 'near': return !!pt && this.#anyNear(c.of, team, pt, c.radius ?? pt.r ?? POINT_FALLBACK_R);
      case 'structures': return this.#countStructures(c.of, team, c.complete ?? true) >= (c.atLeast ?? 1);
      case 'harvesting': return this.#countHarvesting(c.of, team) >= (c.atLeast ?? 1);
      case 'gathered': return minedAmount(this.scenario, team, c.resource ?? 'ore') >= (c.atLeast ?? 1); // mined only (MatchStats.gathered counts the converter income too)
      case 'produced': return (this.#stats()?.teams?.[team]?.produced?.[c.kind ?? 'vehicle'] ?? 0) >= (c.atLeast ?? 1);
      case 'command': return this.#commandHit(c, si);
      case 'groups': return this.#countGroups() >= (c.atLeast ?? 1);
      case 'objective': {
        const state = this.scenario?.objectives?.stateOf?.(c.id) ?? null;
        return Array.isArray(c.state) ? c.state.includes(state) : state === c.state;
      }
      // ---- [UPR2e] more read-only conditions (docs/notes/upr2e-p1.md) ----
      case 'units': return compare(this.#countUnits(c, team), c);
      case 'bayCrew': return compare(this.#countBayCrew(team), c);
      case 'researched': return this.#researched(c.id, team);
      case 'stock': return compare(this.#stockCount(c.part, team), c);
      case 'triggered': return (this.scenario?.triggers?.firedCount?.(c.id) ?? 0) >= (c.atLeast ?? 1);
      case 'counter': return compare(this.scenario?.counters?.[c.id] ?? 0, c);
      case 'flag': return (this.scenario?.flags?.[c.id] === true) === (c.is ?? true);
      case 'zone': return compare(this.#countInZone(c, team), c);
      case 'destroyed': return (this.scenario?.deadCount?.(tagRef(c.tag)) ?? 0) >= (c.atLeast ?? 1);
      case 'resources': return this.#resourcesOk(c, team);
      case 'time': return compare(this.#missionSeconds(), c, 0); // mission time of the simulation (ticks), not wall clock
      default: return false;
    }
  }

  /**
   * `command`: some own executed command of c.types. Plain form (no atLeast / sinceStep / match / contains): seen at all this
   * session (`kind` = queueUnit kind). Counting form: ring log of the types some condition names – count ≥ atLeast (default 1),
   * only commands after the step's first entry with `sinceStep` (si = step of the condition), filtered by kind / match / contains.
   */
  #commandHit(c, si) {
    const types = c.types;
    if (c.atLeast == null && !c.sinceStep && !c.match && !c.contains) {
      let hit = false;
      for (let i = 0; i < types.length; i++) if (this.seenTypes.has(types[i])) { hit = true; break; }
      return hit && (!c.kind || this.seenQueueKinds.has(c.kind));
    }
    let since = -Infinity;
    if (c.sinceStep && si >= 0) {
      since = this.enteredAt?.[si] ?? -1;
      if (since < 0) return false; // the step was never shown yet
    }
    const need = c.atLeast ?? 1;
    let n = 0;
    for (let k = 0; k < this.logLen; k++) {
      const idx = (this.logHead - 1 - k + CMD_LOG_SIZE) % CMD_LOG_SIZE; // newest first: older than the step = stop
      if (this.logAt[idx] < since) break;
      const cmd = this.logCmd[idx];
      if (types.includes(cmd.type) && commandMatches(cmd, c) && ++n >= need) return true;
    }
    return false;
  }

  /** `units`: own live units. kind (mech|vehicle|crew|structure or array; default = mech, vehicle, crew), of (unitId list), crewed, free, hero */
  #countUnits(c, team) {
    const k = c.kind;
    if (k == null) { let n = 0; for (let i = 0; i < MOBILE_KINDS.length; i++) n += this.#countList(KIND_LIST[MOBILE_KINDS[i]], c, team); return n; }
    if (Array.isArray(k)) { let n = 0; for (let i = 0; i < k.length; i++) n += this.#countList(KIND_LIST[k[i]], c, team); return n; }
    return this.#countList(KIND_LIST[k], c, team);
  }

  #countList(name, c, team) {
    const list = name ? this.world[name] : null;
    if (!list) return 0;
    const complete = name === 'structures' ? (c.complete ?? true) : 'any';
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (!alive(u) || u.team !== team || (c.of && !c.of.includes(u.unitId))) continue;
      if (c.crewed != null && name === 'mechs' && !!u.crew !== c.crewed) continue; // mechs only: crew inside (inactive without)
      if (c.free && u.inside) continue;                         // crews: not inside a mech / bay
      if (c.hero && !isHero(u)) continue;
      if (complete !== 'any' && !!u.complete !== complete) continue;
      n++;
    }
    return n;
  }

  /** Crews waiting inside own assembly bays (read of bay.crewQueue; BayCrew.bayCrews would prune it) */
  #countBayCrew(team) {
    const list = this.world.structures ?? EMPTY;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!alive(s) || s.team !== team || !s.complete || !s.stats?.produces?.includes('mech')) continue;
      const q = s.crewQueue;
      if (q) for (let j = 0; j < q.length; j++) if (!q[j].dead && q[j].bay === s) n++;
    }
    return n;
  }

  /** id (string) or every id of the array finished by the team */
  #researched(id, team) {
    const r = this.world.research;
    if (!r || id == null) return false;
    if (Array.isArray(id)) { for (let i = 0; i < id.length; i++) if (!r.isDone(team, id[i])) return false; return id.length > 0; }
    return r.isDone(team, id);
  }

  /** Parts in the stock: model path (string), sum over an array, none given = all parts */
  #stockCount(part, team) {
    const parts = this.world.economy?.parts;
    if (!parts) return 0;
    if (part == null) { // PartStock.total iterates (allocates): Map.forEach with a bound adder does not
      this.stockSum = 0;
      parts.counts[team]?.forEach(this.stockAddFn);
      return this.stockSum;
    }
    if (Array.isArray(part)) { let n = 0; for (let i = 0; i < part.length; i++) n += parts.count(team, part[i]); return n; }
    return parts.count(team, part);
  }

  /** `zone`: live units standing in the scenario zone c.marker ('m:t1' / letter 'm:w'); own (default true) = local team only, else any team */
  #countInZone(c, team) {
    const sc = this.scenario;
    const z = sc?.zones?.zoneOf?.(c.marker) ?? -1;
    if (z < 0) return 0;
    const own = c.own ?? true;
    let n = 0;
    for (let l = 0; l < MOBILE_KINDS.length; l++) {
      if (c.kind != null && !kindAllows(c.kind, MOBILE_KINDS[l])) continue;
      const list = this.world[KIND_LIST[MOBILE_KINDS[l]]];
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!alive(u) || u.inside || (own && u.team !== team) || (c.of && !c.of.includes(u.unitId))) continue;
        if (c.hero && !isHero(u)) continue;
        if (sc.zones.contains(z, u.position.x, u.position.z)) n++;
      }
    }
    return n;
  }

  /** Seconds of mission time: simulation ticks since the scenario started / SIM.tickRate (same on every client, frozen while paused) */
  #missionSeconds() {
    const w = this.world;
    return Math.max(0, (w.tick - (this.scenario?.startTick ?? 0)) / SIM.tickRate);
  }

  /** `resources`: resource (default 'energy', or 'ore') amount compare (atLeast / atMost / eq); lowEnergy true|false; netAtLeast / netAtMost = income − drain per second */
  #resourcesOk(c, team) {
    const eco = this.world.economy;
    if (!eco) return false;
    const res = c.resource ?? 'energy';
    if ((c.atLeast != null || c.atMost != null || c.eq != null) && !compare(eco.amount(team, res), c)) return false;
    if (c.lowEnergy != null && !!eco.isLowEnergy?.(team) !== c.lowEnergy) return false;
    if (c.netAtLeast != null || c.netAtMost != null) {
      const f = eco.energyFlow?.(team);
      const net = f ? f.income - f.drain : 0;
      if ((c.netAtLeast != null && net < c.netAtLeast) || (c.netAtMost != null && net > c.netAtMost)) return false;
    }
    return true;
  }

  #stats() {
    if (this.getStats) return this.getStats();
    return (typeof window !== 'undefined' ? window.steelMen?.game?.match?.stats : null) ?? null;
  }

  /** Own selected units: of (unitId list), kind (mech|vehicle|crew|structure or array), hero (the mission hero) */
  #countSelected(c, team) {
    const sel = this.input?.selection ?? EMPTY;
    const of = c.of;
    let n = 0;
    for (let i = 0; i < sel.length; i++) {
      const u = sel[i];
      if (!alive(u) || u.team !== team || (of && !of.includes(u.unitId))) continue;
      if (c.kind != null && !kindAllows(c.kind, kindOf(u))) continue;
      if (c.hero && !isHero(u)) continue;
      n++;
    }
    return n;
  }

  #anyNear(of, team, p, r) {
    return nearIn(this.world.vehicles, of, team, p, r * r) || nearIn(this.world.mechs, of, team, p, r * r);
  }

  /** complete: true = finished only, false = unfinished only, 'any' = both */
  #countStructures(of, team, complete) {
    const list = this.world.structures ?? EMPTY;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!alive(s) || s.team !== team || (of && !of.includes(s.unitId))) continue;
      if (complete === 'any' || !!s.complete === complete) n++;
    }
    return n;
  }

  #countHarvesting(of, team) {
    const list = this.world.vehicles ?? EMPTY;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (alive(v) && v.team === team && (!of || of.includes(v.unitId)) && v.order?.type === 'harvest') n++;
    }
    return n;
  }

  /** Stored control groups (CommandInput keeps only non-empty ones; Map size = no iterator allocation) */
  #countGroups() { return this.input?.groups?.size ?? 0; }

  #onCommand(cmd) {
    if (this.disposed || this.skipped || !this.def || cmd?.team !== this.#teamNow()) return;
    this.seenTypes.add(cmd.type);
    if (cmd.type === 'queueUnit' && cmd.kind) this.seenQueueKinds.add(cmd.kind);
    if (this.watchTypes.has(cmd.type)) { // counted by a condition: ring log (references; commands are plain data, never changed later)
      this.logCmd[this.logHead] = cmd;
      this.logAt[this.logHead] = this.clock;
      this.logHead = (this.logHead + 1) % CMD_LOG_SIZE;
      if (this.logLen < CMD_LOG_SIZE) this.logLen++;
    }
    this.idle = 0;
  }

  // ---------- points / markers ----------

  /**
   * { from: 'start', forward, side, radius }: from the local side's start, `forward` along the direction the start faces,
   * `side` to its right. { deposit: 'nearStart', radius? }: the ore deposit nearest to the start (not depleted).
   * @returns {{x: number, z: number, r: number}|null}
   */
  #resolvePoint(spec) {
    if (spec.marker || spec.ref) { const pts = []; this.#markerPoints(spec, pts); return pts[0] ?? null; } // { marker: 'm:t1' }: its centre, radius = half its longer side
    const team = this.#teamNow();
    const start = this.scenario?.points?.('start', team)?.[0] ?? null;
    if (!start) return null;
    if (spec.deposit) {
      let best = null, bestD = Infinity;
      const deps = this.world.economy?.deposits ?? EMPTY;
      for (let i = 0; i < deps.length; i++) {
        const d = deps[i];
        if (d.depleted) continue;
        const dd = (d.x - start.x) ** 2 + (d.z - start.z) ** 2;
        if (dd < bestD) { bestD = dd; best = d; }
      }
      return best ? { x: best.x, z: best.z, r: spec.radius ?? (best.radius || POINT_FALLBACK_R) } : null;
    }
    const yaw = start.yaw ?? 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const fwd = spec.forward ?? 0, side = spec.side ?? 0;
    return { x: start.x + fx * fwd + fz * side, z: start.z + fz * fwd - fx * side, r: spec.radius ?? POINT_FALLBACK_R };
  }

  /**
   * { marker: 'm:t1' | 'm:w', radius?, towardCentre? }: appends the centre of every instance of the marker as { x, z, r };
   * r = radius or half the longer side of the marker; towardCentre = shifts the point that many units towards the map centre.
   */
  #markerPoints(spec, out) {
    const sc = this.scenario;
    if (!sc?.points) return;
    const ref = spec.marker ?? spec.ref; // 'm:t1' | 'm:w' | 'start:1' | 'start:<sideId>' (Scenario.points)
    const pts = sc.points(ref);
    const box = sc.markerRect?.(ref);
    const r = spec.radius ?? (box ? Math.max(box.x1 - box.x0, box.z1 - box.z0) / 2 : POINT_FALLBACK_R);
    for (let i = 0; i < pts.length; i++) {
      let { x, z } = pts[i];
      const d = Math.hypot(x, z);
      if (spec.towardCentre && d > 1e-6) { const k = Math.min(spec.towardCentre, d) / d; x -= x * k; z -= z * k; }
      out.push({ x, z, r });
    }
  }

  /**
   * Highlight of step i for this client's co-op role: `highlightVariants.coopA` / `.coopB` entries override the fields of
   * `highlight` (shallow merge, cached); without co-op / without a variant plain `highlight`. null = nothing to highlight.
   */
  #hl(i) {
    const st = this.def?.steps[i];
    if (!st) return null;
    const variant = st.highlightVariants?.[ROLE_VARIANT[this.#roleNow()]];
    if (!variant) return st.highlight ?? null;
    let h = this.hlMerged?.[i];
    if (!h) { h = { ...(st.highlight ?? null), ...variant }; if (this.hlMerged) this.hlMerged[i] = h; }
    return h;
  }

  /**
   * Resolved extra shapes of step i (cached once everything is found): highlight.zones = marker refs → boxes { x0, z0, x1, z1 }
   * (one per marker instance), highlight.points = point specs ({ marker | from | deposit … }) → { x, z, r }.
   * @returns {{zones: object[]|null, points: object[]|null}}
   */
  #shapesOf(i) {
    const h = this.#hl(i);
    if (!h || (!h.zones && !h.points)) return SHAPES_NONE;
    const cached = this.shapes?.[i];
    if (cached) return cached;
    const map = this.world?.map;
    let zones = null;
    let points = null;
    if (h.zones && map) {
      zones = [];
      for (const ref of h.zones) {
        const id = typeof ref === 'string' && ref.startsWith('m:') ? ref.slice(2) : null;
        if (!id) continue;
        // same rectangle as the scenario computes (TutorialMarkers.zoneOf = scenario.markerRect); a letter key = one box per instance
        const one = map.marker?.(id);
        if (one) { const b = TutorialMarkers.zoneOf(this.world, ref); if (b) zones.push(b); continue; }
        for (const m of map.markersOfKey?.(id) ?? EMPTY) {
          const b = TutorialMarkers.zoneOf(this.world, `m:${m.id}`);
          if (b) zones.push(b);
        }
      }
    }
    if (h.points) {
      points = [];
      for (const spec of h.points) {
        if (spec.marker || spec.ref) this.#markerPoints(spec, points);
        else { const p = this.#resolvePoint(spec); if (p) points.push(p); }
      }
    }
    const shape = { zones, points };
    const complete = (!h.zones || zones?.length > 0) && (!h.points || points.length >= h.points.length);
    if (complete && this.shapes) this.shapes[i] = shape; // otherwise retried at the next showing (start / deposits not known yet)
    return shape;
  }

  /** Resolved point of step i (cached once found; retried while the start / deposits are not known yet) */
  #pointOf(i) {
    let p = this.stepPoints?.[i] ?? null;
    if (!p && this.def?.steps[i]?.point) {
      p = this.#resolvePoint(this.def.steps[i].point);
      if (p && this.stepPoints) this.stepPoints[i] = p;
    }
    return p;
  }

  #showMarkers(on) {
    const m = this.markers;
    const h = this.current >= 0 ? this.#hl(this.current) : null;
    if (!on || !h) {
      if (this.markersOn) m?.clear?.();
      this.markersOn = false;
      this.unitsA.length = 0;
      this.entA.length = 0;
      return;
    }
    this.markersOn = true;
    this.markersLeft = this.settings.highlightSeconds;
    m?.clear?.();
    this.unitsA.length = 0;
    this.entA.length = 0;
    this.#refreshUnits(h, true);
    this.#refreshEntities(h, true);
    if (h.point && this.point) m?.setPoint?.(this.point.x, this.point.z, this.point.r);
    const shape = this.#shapesOf(this.current);
    if (shape.zones) m?.setZones?.(shape.zones);
    if (shape.points) m?.setPoints?.(shape.points);
  }

  /**
   * Marker units of the step (own, alive; none while `unitsUnless` holds); setUnits only when the set changed.
   * highlight.units: { of: [unitId], kind: mech|vehicle|crew|structure (or array), hero: true }; without `kind` vehicles, mechs and
   * structures are searched (crews only with kind: "crew").
   */
  #refreshUnits(h, force = false) {
    const out = this.unitsB;
    out.length = 0;
    if (h?.units && !(h.unitsUnless && this.#cond(h.unitsUnless, null, this.current))) {
      const team = this.#teamNow();
      const of = h.units.of ?? null;
      const kind = h.units.kind ?? null;
      const hero = h.units.hero === true;
      if (kindAllows(kind, 'vehicle')) collectOwn(this.world.vehicles, of, team, out, hero);
      if (kindAllows(kind, 'mech')) collectOwn(this.world.mechs, of, team, out, hero);
      if (kindAllows(kind, 'structure')) collectOwn(this.world.structures, of, team, out, hero);
      if (kind != null && kindAllows(kind, 'crew')) collectOwn(this.world.crews, of, team, out, hero);
    }
    const prev = this.unitsA;
    let same = !force && prev.length === out.length;
    for (let i = 0; same && i < out.length; i++) same = prev[i] === out[i];
    if (same) return;
    this.unitsA = out;
    this.unitsB = prev;
    this.markers?.setUnits?.(out);
  }

  /**
   * highlight.entities: scenario unit references (any team, e.g. "tag:gate", "entity:bridge", "@hero", "wave:w1") → live units
   * → markers.setEntities(units); only called when the set changed.
   */
  #refreshEntities(h, force = false) {
    const refs = h?.entities;
    if (!refs) return;
    const out = this.entB;
    out.length = 0;
    const sc = this.scenario;
    if (sc?.collectUnits) for (let i = 0; i < refs.length; i++) sc.collectUnits(refs[i], out);
    const prev = this.entA;
    let same = !force && prev.length === out.length;
    for (let i = 0; same && i < out.length; i++) same = prev[i] === out[i];
    if (same) return;
    this.entA = out;
    this.entB = prev;
    this.markers?.setEntities?.(out);
  }

  // ---------- text / voice ----------

  #paintHint(pulse) {
    if (!this.hud?.setCoachHint) return;
    if (this.current < 0 && !this.showingDone && !this.subtitle) { this.hud.setCoachHint(null); return; }
    this.hud.setCoachHint(this.textFn, {
      line: this.lineFn, onSkipStep: this.showingDone || this.current < 0 ? null : this.skipStepFn, onCancel: this.showingDone ? null : this.cancelFn, pulse,
    });
  }

  /** Text of the hint (also re-run by the HUD on a language change) */
  #text() {
    if (this.showingDone) return this.def?.doneKey ? t(this.def.doneKey) : '';
    const st = this.current >= 0 ? this.def?.steps[this.current] : null;
    if (!st) return '';
    const variant = st.variants?.[ROLE_VARIANT[this.#roleNow()]];
    const key = this.waiting && st.waitTextKey ? st.waitTextKey : (variant ?? st.textKey);
    const params = {};
    if (st.keys) for (const name of Object.keys(st.keys)) params[name] = keyHint(st.keys[name]);
    let text = t(key, params);
    if (st.explainKey && !(this.waiting && st.waitTextKey)) text += ` ${t(st.explainKey)}`;
    return text.replace(/\s+([.,;:])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  }

  /** Subtitle of the guide line playing ("Name: text"), or null */
  #lineText() {
    const l = this.subtitle;
    if (!l) return null;
    const v = this.#voiceIds();
    const text = t(l.textKey ?? `dlg.${v.mission}.${l.id}`);
    const ch = this.hud?.characters?.[l.speaker];
    const name = ch?.nameKey && t(ch.nameKey) !== ch.nameKey ? t(ch.nameKey) : l.speaker;
    return t('tutorial.line', { name, text });
  }

  /** step = index whose line it is (-1 = done line, never stale) */
  #queueLine(line, step) {
    if (!line?.id || this.playedLines.has(line.id)) return;
    this.playedLines.add(line.id);
    this.lineQueue.push({ line, step });
  }

  #pumpLines(dt) {
    if (this.subtitle) {
      if (this.#dialogActive()) { this.voice.stop(); this.subtitle = null; this.lineLeft = 0; this.#paintHint(false); return; } // the story wins
      this.subLeft -= dt;
      if (this.subLeft <= 0) { this.subtitle = null; this.#paintHint(false); }
    }
    if (this.lineLeft > 0) { this.lineLeft -= dt; return; }
    if (!this.lineQueue.length || this.#dialogActive()) return;
    this.#speak(this.lineQueue.shift().line);
  }

  #speak(line) {
    const sec = line.seconds ?? LINE_FALLBACK_S;
    this.subtitle = line;
    this.subLeft = sec;
    this.lineLeft = sec + this.settings.lineGapSeconds;
    this.#paintHint(false);
    const v = this.#voiceIds();
    if (!v.campaign || !v.mission) return;
    this.voice.load(v.campaign, v.mission).then(() => {
      // a missing file (not in the dub index yet) is skipped silently – the subtitle stays
      if (this.disposed || this.subtitle !== line || !(this.voice.mission?.entry?.[line.id] > 0)) return;
      this.voice.playLine({ line: line.id, speaker: line.speaker });
    });
  }
}

/** "(key: Q)" of a KEYBINDINGS action (first key), "controlGroup<n>" = modifier + group key; '' when the action has no key */
function keyHint(action) {
  let label = '';
  if (typeof action === 'string' && action.startsWith(GROUP_PREFIX)) {
    const codes = KEYBINDINGS.controlGroups?.[Number(action.slice(GROUP_PREFIX.length)) - 1];
    if (codes?.length) label = `${t(`tutorial.mod.${KEYBINDINGS.groupModifier}`)}+${keyLabel(codes[0])}`;
  } else {
    const codes = KEYBINDINGS[action];
    if (Array.isArray(codes) && codes.length) label = keyLabel(codes[0]);
  }
  return label ? t('tutorial.key', { key: label }) : '';
}
