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
// Reads: world.scenario (tutorial, points, objectives, ended), input.selection / input.groups, world.vehicles / mechs /
// structures / economy.deposits, mined amount (scenario conditions minedAmount), match statistics (getStats: produced), commandBus.onExecuted (own team only), hud.dialog.visible.
import { KEYBINDINGS, TUTORIAL } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { keyLabel } from '../SettingsKeybindings.js';
import { setUiHighlight } from '../tutorialHighlight.js';
import { CampaignVoice } from '../../audio/CampaignVoice.js';
import { localTeam } from '../../core/LocalPlayer.js';
import { cancelTutorials } from '../../core/Profile.js';
import { minedAmount } from '../../game/scenario/conditions.js'; // read only: ore really mined (not the converter income)

// Defaults of data `settings` (every tutorial file should set its own; docs/notes/upr2b-tutorial-coach.md)
const SETTINGS_FALLBACK = Object.freeze({
  startDelaySeconds: 2, waitForDialog: true, idleSeconds: 45, highlightSeconds: 15, checkHz: 4,
  lineGapSeconds: 1, optionalSeconds: 25, doneSeconds: 10,
});
const LINE_FALLBACK_S = 4;           // guide line without `seconds`
const POINT_FALLBACK_R = 14;         // marked point without radius (world units)
const STEP_OPEN = 0, STEP_DONE = 1, STEP_EXPIRED = 2; // doneSteps values
const GROUP_PREFIX = 'controlGroup'; // keys: "controlGroup<n>" = group modifier + key of group n
const ROLE_VARIANT = { host: 'coopA', guest: 'coopB' };
const EMPTY = Object.freeze([]);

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

/** Appends the own live units of `of` (null = any) to out */
function collectOwn(list, of, team, out) {
  if (!list) return;
  for (let i = 0; i < list.length; i++) {
    const u = list[i];
    if (alive(u) && u.team === team && (!of || of.includes(u.unitId))) out.push(u);
  }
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
    this.offExec = commandBus?.onExecuted?.((cmd) => this.#onCommand(cmd)) ?? null;
    this.unitsA = [];                // marker units shown (reused buffers, swapped)
    this.unitsB = [];
    this.lineQueue = [];             // { line, step } waiting for a free moment
    this.seenTypes = new Set();      // own executed command types (this session)
    this.seenQueueKinds = new Set(); // kinds of own executed queueUnit commands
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
      this.highlight?.(this.def.steps[this.current].highlight?.ui ?? null);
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
    this.unitsA.length = this.unitsB.length = this.lineQueue.length = 0;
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
    this.playedLines.clear();
    this.loadToken = (this.loadToken ?? 0) + 1;
  }

  #load(id) {
    const tk = this.loadToken;
    fetchTutorial(id).then((def) => {
      if (this.disposed || tk !== this.loadToken || !def || !Array.isArray(def.steps)) return;
      this.def = def;
      this.settings = { ...SETTINGS_FALLBACK, ...(def.settings ?? {}) };
      this.doneSteps = new Uint8Array(def.steps.length);
      this.stepPoints = new Array(def.steps.length).fill(null);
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
      if (done[i] === STEP_OPEN && this.#cond(st.done, st.point ? this.#pointOf(i) : null)) {
        done[i] = STEP_DONE;
        if (this.started && st.doneLine) this.#queueLine(st.doneLine, -1);
      }
      if (done[i] === STEP_DONE && !st.optional) lastDone = i;
    }
    for (let i = 0; i < lastDone; i++) if (done[i] === STEP_OPEN && steps[i].impliedByLater) done[i] = STEP_DONE;

    if (!this.started) {
      if (this.clock < s.startDelaySeconds || (s.waitForDialog && this.#dialogActive())) return;
      this.started = true;
    }
    if (this.showingDone) return;
    // optional step shown long enough: let it go
    if (this.current >= 0 && steps[this.current].optional && done[this.current] === STEP_OPEN && this.stepTime >= s.optionalSeconds) {
      done[this.current] = STEP_EXPIRED;
    }
    let next = -1;
    let open = false;
    for (let i = 0; i < steps.length; i++) {
      if (done[i] !== STEP_OPEN) continue;
      open = true;
      if (steps[i].when && !this.#cond(steps[i].when)) continue; // waits for its moment, a later step may go first
      next = i;
      break;
    }
    if (!open) { this.#finish(); return; }
    if (next !== this.current) { this.#enter(next); return; }
    if (next < 0) return;
    const st = steps[next];
    const waiting = !!st.wait && this.#cond(st.wait);
    if (waiting !== this.waiting) { this.waiting = waiting; this.#paintHint(false); }
    if (this.markersOn) this.#refreshUnits(st);
  }

  /** Makes step `i` the current one (-1 = nothing to show now) */
  #enter(i) {
    this.current = i;
    this.stepTime = 0;
    this.idle = 0;
    this.waiting = false;
    const st = i >= 0 ? this.def.steps[i] : null;
    this.point = st?.point ? this.#pointOf(i) : null;
    for (let k = this.lineQueue.length - 1; k >= 0; k--) { // lines of steps already passed are stale
      const q = this.lineQueue[k];
      if (q.step >= 0 && q.step !== i) this.lineQueue.splice(k, 1);
    }
    if (!st) { this.highlight?.(null); this.#showMarkers(false); this.#paintHint(false); return; }
    this.waiting = !!st.wait && this.#cond(st.wait);
    this.highlight?.(st.highlight?.ui ?? null);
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

  /** pt = marked point of the step the condition belongs to (`near`), null = none */
  #cond(c, pt = null) {
    if (!c) return false;
    if (c.any) { for (let i = 0; i < c.any.length; i++) if (this.#cond(c.any[i], pt)) return true; return false; }
    if (c.all) { for (let i = 0; i < c.all.length; i++) if (!this.#cond(c.all[i], pt)) return false; return c.all.length > 0; }
    if (c.not) return !this.#cond(c.not, pt);
    const team = this.#teamNow();
    switch (c.type) {
      case 'selected': return this.#countSelected(c.of, team) >= (c.atLeast ?? 1);
      case 'near': return !!pt && this.#anyNear(c.of, team, pt, c.radius ?? pt.r ?? POINT_FALLBACK_R);
      case 'structures': return this.#countStructures(c.of, team, c.complete ?? true) >= (c.atLeast ?? 1);
      case 'harvesting': return this.#countHarvesting(c.of, team) >= (c.atLeast ?? 1);
      case 'gathered': return minedAmount(this.scenario, team, c.resource ?? 'ore') >= (c.atLeast ?? 1); // mined only (MatchStats.gathered counts the converter income too)
      case 'produced': return (this.#stats()?.teams?.[team]?.produced?.[c.kind ?? 'vehicle'] ?? 0) >= (c.atLeast ?? 1);
      case 'command': {
        let hit = false;
        for (let i = 0; i < c.types.length; i++) if (this.seenTypes.has(c.types[i])) { hit = true; break; }
        return hit && (!c.kind || this.seenQueueKinds.has(c.kind));
      }
      case 'groups': return this.#countGroups() >= (c.atLeast ?? 1);
      case 'objective': {
        const state = this.scenario?.objectives?.stateOf?.(c.id) ?? null;
        return Array.isArray(c.state) ? c.state.includes(state) : state === c.state;
      }
      default: return false;
    }
  }

  #stats() {
    if (this.getStats) return this.getStats();
    return (typeof window !== 'undefined' ? window.steelMen?.game?.match?.stats : null) ?? null;
  }

  #countSelected(of, team) {
    const sel = this.input?.selection ?? EMPTY;
    let n = 0;
    for (let i = 0; i < sel.length; i++) {
      const u = sel[i];
      if (alive(u) && u.team === team && (!of || of.includes(u.unitId))) n++;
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
    this.idle = 0;
  }

  // ---------- points / markers ----------

  /**
   * { from: 'start', forward, side, radius }: from the local side's start, `forward` along the direction the start faces,
   * `side` to its right. { deposit: 'nearStart', radius? }: the ore deposit nearest to the start (not depleted).
   * @returns {{x: number, z: number, r: number}|null}
   */
  #resolvePoint(spec) {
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
    const st = this.current >= 0 ? this.def?.steps[this.current] : null;
    if (!on || !st?.highlight) {
      if (this.markersOn) m?.clear?.();
      this.markersOn = false;
      this.unitsA.length = 0;
      return;
    }
    this.markersOn = true;
    this.markersLeft = this.settings.highlightSeconds;
    m?.clear?.();
    this.unitsA.length = 0;
    this.#refreshUnits(st, true);
    if (st.highlight.point && this.point) m?.setPoint?.(this.point.x, this.point.z, this.point.r);
  }

  /** Marker units of the step (own, alive; none while `unitsUnless` holds); setUnits only when the set changed */
  #refreshUnits(st, force = false) {
    const h = st.highlight;
    const out = this.unitsB;
    out.length = 0;
    if (h?.units && !(h.unitsUnless && this.#cond(h.unitsUnless))) {
      const team = this.#teamNow();
      const of = h.units.of ?? null;
      collectOwn(this.world.vehicles, of, team, out);
      collectOwn(this.world.mechs, of, team, out);
      collectOwn(this.world.structures, of, team, out);
    }
    const prev = this.unitsA;
    let same = !force && prev.length === out.length;
    for (let i = 0; same && i < out.length; i++) same = prev[i] === out[i];
    if (same) return;
    this.unitsA = out;
    this.unitsB = prev;
    this.markers?.setUnits?.(out);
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
