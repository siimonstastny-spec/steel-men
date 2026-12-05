// Steel Men – campaign menu (screen 'campaign' of MainMenu): four campaigns (SCENARIO.campaigns order; one without missions in its
// data file is locked), mission route map (open / done / locked + highest difficulty finished), difficulty choice, Briefing.
// Progress comes from src/core/CampaignProgress.js. Nothing here touches the simulation. The DOM is redrawn only on events
// (data loaded, click, key, language change = MainMenu re-attach). Mouse and keyboard: Tab / arrows / Enter, Esc = back.
// [UPR2b] Until TUTORIAL.recommendedMission of TUTORIAL.recommendedCampaign is won, only that campaign is highlighted and picking
// another one asks first (ConfirmDialog); the co-op host publishes the briefing's tutorial switch with the mission choice.
import { SCENARIO, TUTORIAL } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { getStats } from '../../data/Stats.js';
import {
  CAMPAIGN_DIFFICULTIES, isOpen, progress, setOrder, getDifficulty, setDifficulty,
} from '../../core/CampaignProgress.js';
import { isTutorialOn } from '../../core/Profile.js'; // [UPR2b]
import { confirmDialog } from '../ConfirmDialog.js'; // [UPR2b]
import { iconHtml } from '../icons.js';
import { Briefing } from './Briefing.js';
import { CoopLobby, coopStripHtml, partnerHtml } from './CoopLobby.js'; // [K7] co-op entry, status strip
import { COOP_UI } from './coopShared.js'; // [K7]
import { canRestoreHere } from '../../game/SaveGame.js'; // [K7] a loaded co-op save needs a fresh page
import { SolarPrologue } from './SolarPrologue.js'; // [PRO1] prologue cutscene (auto once, button "Prologue")

const MAP_COLUMNS = 5; // missions per row of the route map (rows are drawn as separate flex rows; arrow Up / Down jumps this far)
const COLOR_RE = /^#[0-9a-f]{3,8}$/i;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const FOCUS_ATTRS = ['data-campaign', 'data-mission', 'data-difficulty', 'data-cmp']; // what survives a redraw (focus is restored)

// Mission title; an untranslated one (t() returns the key) shows the mission id instead of the bare key
function missionTitle(id) {
  const key = `mission.${id}.title`;
  const text = t(key);
  return text === key ? id : text;
}

const PROGRESS_ID_RE = /^[\w-]{1,32}$/;
/** [K7] The host's progress arrives over the network: only plain mission ids / known difficulties, no prototype tricks */
function cleanProgress(raw) {
  const out = { unlocked: 0, done: Object.create(null) };
  if (!raw || typeof raw !== 'object') return out;
  if (Number.isInteger(raw.unlocked) && raw.unlocked >= 0) out.unlocked = Math.min(raw.unlocked, COOP_UI.maxProgressIndex);
  if (raw.done && typeof raw.done === 'object') {
    for (const [mid, d] of Object.entries(raw.done)) {
      if (!PROGRESS_ID_RE.test(mid) || !d || !CAMPAIGN_DIFFICULTIES.includes(d.difficulty)) continue;
      out.done[mid] = { difficulty: d.difficulty, bonus: [], at: 0 };
    }
  }
  return out;
}

async function fetchJson(url) {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    return res.ok ? await res.json() : null;
  } catch { return null; } // missing file / offline / broken JSON = "no data"
}

export class CampaignMenu {
  /**
   * @param {object} opts
   * @param {() => void} opts.onBack  back to the home screen
   * @param {(settingsCampaign: {campaignId: string, missionId: string, mission: object, difficulty: string, coop: boolean}) => void} opts.onStart
   *        Start in the briefing (MainMenu hides the menu and calls startMission from main.js)
   * @param {boolean} [opts.canStart=true]  false = no startMission wired (Start disabled)
   * @param {(cid: string) => Promise<object|null>} [opts.loadCampaign]  default: fetch SCENARIO.campaignsUrl + cid + '.json'
   * @param {(cid: string, entry: object) => Promise<object|null>} [opts.loadMission]  default: fetch SCENARIO.missionsUrl + entry.file + '.json'
   *        (a mission entry without `file` is not made yet: shown as "soon", never opened)
   * @param {{ createTransport: Function, onStart: (info: object, session: object) => void, api?: object }|null} [opts.coop]
   *        [K7] co-op campaign: "Play with two" button, CoopLobby; onStart = the shared mission starts (MainMenu wraps it in the loading screen)
   * @param {object|null} [opts.saveLoad]  [K7] SaveLoadView for "Load co-op game"
   */
  constructor({ onBack, onStart, canStart = true, loadCampaign = null, loadMission = null, coop = null, saveLoad = null }) {
    this.onBack = onBack;
    this.onStart = onStart;
    this.canStart = canStart;
    this.coopOpts = coop;
    this.autoBrief = false;     // [K7] a resumed host session opens its briefing as soon as the data are loaded
    this.coopCtl = coop ? new CoopLobby({
      coop, saveLoad,
      onSession: (session, pending) => this.#onCoopSession(session, pending),
      onChange: () => this.#syncCoop(),
      onLeft: () => this.#onCoopLeft(),
      onBack: () => this.#coopBack(),
    }) : null;
    this.loadCampaign = loadCampaign ?? ((cid) => fetchJson(`${SCENARIO.campaignsUrl}${cid}.json`));
    this.loadMission = loadMission ?? ((cid, entry) => fetchJson(`${SCENARIO.missionsUrl}${entry.file}.json`));
    this.el = null;
    this.briefing = null;
    this.data = new Map();      // cid -> campaign data | null (null = no file / no missions = locked); filled once per page
    this.loaded = false;
    this.loading = false;
    this.view = 'map';          // 'map' | 'briefing'
    this.isOpenNow = false;     // the screen is visible: the key listener is on
    this.selectedCid = null;
    this.selectedMission = null;
    this.wanted = null;         // { campaignId, missionId } from preselect()
    this.difficulty = getDifficulty();
    this.disposed = false;
    this.prologue = null;       // [PRO1] running SolarPrologue (solo only)
    this.briefToken = 0;       // drops a mission fetch that finished after Back / another mission
    this.otherCampaignOk = false; // [UPR2b] the player confirmed another campaign than the recommended one (asked once per page)
    this.onKey = (e) => this.#key(e);
    this.onClick = (e) => this.#click(e);
  }

  /** Mounts into a section (MainMenu calls it on every re-render, e.g. language change; the state is kept) */
  attach(el) {
    this.#detach();
    this.el = el;
    el.innerHTML = `
      <div data-cmp-view="map"></div>
      <div class="cmp-briefing" data-cmp-view="briefing" hidden></div>
      <div class="cmp-coop" data-cmp-view="coop" hidden></div>`;
    this.briefing = new Briefing(el.querySelector('[data-cmp-view="briefing"]'), {
      onStart: (s) => this.onStart?.(s),
      onBack: () => this.#backFromBriefing(),
      canStart: this.canStart,
      onReady: (ready) => this.#coopCall((s) => s.setReady(ready)), // [K7]
      onCoopStart: () => this.#sess()?.start(),                      // [K7]
      onTutorial: (on) => this.#coopTutorial(on),                    // [UPR2b]
    });
    this.coopCtl?.attach(el.querySelector('[data-cmp-view="coop"]')); // [K7]
    el.addEventListener('click', this.onClick);
    this.#applyView();
    this.#renderMap();
    if (this.view === 'briefing') this.#reopenBriefing();
  }

  #detach() {
    this.el?.removeEventListener('click', this.onClick);
    this.briefing?.dispose();
    this.briefing = null;
    this.el = null;
  }

  /**
   * The next open() selects this campaign and mission (mission omitted / not open / not made = the campaign's current mission:
   * first playable one not finished yet, i.e. the next one after a win). Unknown or locked campaign = ignored.
   */
  preselect(campaignId, missionId = null) {
    this.wanted = { campaignId, missionId };
  }

  /** The screen became visible (MainMenu.show('campaign')): reload progress, select the current mission, listen for keys */
  open() {
    this.view = 'map';
    this.briefToken++;
    this.difficulty = getDifficulty();
    this.isOpenNow = true;
    document.addEventListener('keydown', this.onKey);
    this.#applyView();
    if (this.loaded) { this.#pickSelection(true); this.#renderMap(true); }
    else { this.#renderMap(); this.#loadAll(); }
    if (!this.#sess() && SolarPrologue.shouldAutoPlay()) this.#playPrologue(); // [PRO1] first visit: once, before choosing a campaign
  }

  /** [PRO1] Plays the prologue over the menu (solo only; the overlay swallows the keys). Called by open() once and by the Prologue button. */
  async #playPrologue() {
    if (this.prologue || this.disposed || this.#sess()) return;
    const p = new SolarPrologue({ parent: document.body });
    this.prologue = p;
    try { await p.play(); } finally {
      p.dispose();
      if (this.prologue === p) this.prologue = null;
    }
    if (!this.disposed && this.isOpenNow) this.el?.querySelector('[data-cmp="prologue"]')?.focus({ preventScroll: true });
  }

  #stopPrologue() {
    const p = this.prologue;
    this.prologue = null;
    p?.dispose();
  }

  close() {
    this.#stopPrologue(); // [PRO1]
    this.isOpenNow = false;
    document.removeEventListener('keydown', this.onKey);
    this.coopCtl?.leave(); // [K7] leaving the screen drops an unstarted co-op session (after the game start the session is the game's)
  }

  /** [K7] Enter a restored co-op session (CoopSession.pendingResume() after a reload); call after show('campaign') / openCoopResume() */
  resumeCoop(pending) {
    if (!this.coopCtl || !pending) return;
    this.#stopPrologue(); // [PRO1] never in co-op
    this.view = 'coop';
    this.#applyView();
    this.coopCtl.resume(pending);
  }

  dispose() {
    this.disposed = true;
    this.close();
    this.coopCtl?.dispose();
    this.coopCtl = null;
    this.#detach();
    this.onBack = null;
    this.onStart = null;
  }

  // ---------- data ----------

  async #loadAll() {
    if (this.loading) return;
    this.loading = true;
    const cids = SCENARIO.campaigns ?? [];
    const results = await Promise.all(cids.map((cid) => this.loadCampaign(cid).catch(() => null)));
    if (this.disposed) return;
    cids.forEach((cid, i) => {
      const d = results[i];
      const ok = d && Array.isArray(d.missions) && d.missions.some((m) => m.file); // no mission file in the data = campaign locked
      this.data.set(cid, ok ? d : null);
      if (ok) setOrder(cid, d.missions.map((m) => m.id));
    });
    this.loaded = true;
    this.loading = false;
    if (this.isOpenNow && this.view === 'map') { this.#pickSelection(true); this.#renderMap(true); }
    this.#syncCoop(); // [K7] a resumed session waited for the data
  }

  #cids() { return SCENARIO.campaigns ?? []; }
  #campaign(cid) { return this.data.get(cid) ?? null; }
  #locked(cid) { return !this.#campaign(cid); }

  /** 'done' | 'open' | 'locked' (not reached yet) | 'soon' (no mission file in the data yet) */
  #stateOf(m, i, p) {
    if (!m.file) return 'soon';
    if (p.done[m.id]) return 'done';
    return i <= p.unlocked ? 'open' : 'locked';
  }

  /** Mission that is "next" in a campaign: the first playable one not finished yet, else the last playable (null: none) */
  #currentMission(cid) {
    const d = this.#campaign(cid);
    if (!d) return null;
    const p = this.#progressOf(cid);
    const playable = d.missions.filter((m, i) => this.#stateOf(m, i, p) !== 'locked' && m.file);
    return (playable.find((m) => !p.done[m.id]) ?? playable[playable.length - 1])?.id ?? null;
  }

  /** Keeps selectedCid / selectedMission valid; `reset` jumps to the current mission of the (kept or first available) campaign */
  #pickSelection(reset = false) {
    const gc = this.#readOnly() ? this.#choice() : null; // [K7] the guest (and the host of a loaded save) follow the fixed choice
    if (gc) { this.selectedCid = gc.campaignId; this.selectedMission = gc.missionId; this.difficulty = gc.difficulty; return; }
    const want = this.wanted; // preselect(): applied once, when the data are loaded
    if (want && this.#campaign(want.campaignId)) {
      this.wanted = null;
      this.selectedCid = want.campaignId;
      const d = this.#campaign(want.campaignId);
      const ok = want.missionId && d.missions.some((m) => m.id === want.missionId && m.file) && this.#viewOpen(want.campaignId, want.missionId);
      this.selectedMission = ok ? want.missionId : this.#currentMission(want.campaignId);
      return;
    }
    if (!this.selectedCid || this.#locked(this.selectedCid)) {
      this.selectedCid = this.#cids().find((cid) => !this.#locked(cid)) ?? null;
      reset = true;
    }
    if (!this.selectedCid) { this.selectedMission = null; return; }
    const d = this.#campaign(this.selectedCid);
    const valid = d.missions.some((m) => m.id === this.selectedMission && m.file) && this.#viewOpen(this.selectedCid, this.selectedMission);
    if (reset || !valid) this.selectedMission = this.#currentMission(this.selectedCid);
  }

  // ---------- [K7] co-op helpers ----------

  #sess() { return this.coopCtl?.session ?? null; }
  #isGuest() { const s = this.#sess(); return !!s && s.role !== 'host'; }
  /** Host of a LOADED co-op save: the mission is fixed by the save (the lobby ignores another choice), the map is read-only like the guest's */
  #isContinueHost() { const s = this.#sess(); return !!s && s.role === 'host' && !!s.state?.isContinue && !!s.state?.choice; }
  #readOnly() { return this.#isGuest() || this.#isContinueHost(); }

  /** The progress the map shows: the guest sees the HOST's progress (read-only), everybody else their own */
  #progressOf(cid) {
    if (this.#isGuest()) return cleanProgress(this.#sess().state?.hostProgress?.[cid]);
    return progress(cid);
  }

  /** Is the mission open on the map being shown (the guest: for the host)? */
  #viewOpen(cid, mid) {
    if (!this.#isGuest()) return isOpen(cid, mid);
    const i = this.#campaign(cid)?.missions.findIndex((m) => m.id === mid) ?? -1;
    if (i < 0) return false;
    const p = this.#progressOf(cid);
    return i <= p.unlocked || !!p.done[mid];
  }

  /** The host's choice as the guest may use it (known campaign + mission with a file + known difficulty), else null */
  #choice() {
    const c = this.#sess()?.state?.choice;
    if (!c || typeof c !== 'object') return null;
    const m = this.#campaign(String(c.campaignId))?.missions.find((x) => x.id === c.missionId && x.file);
    if (!m || !CAMPAIGN_DIFFICULTIES.includes(c.difficulty)) return null;
    return { campaignId: String(c.campaignId), missionId: m.id, difficulty: c.difficulty, tutorial: c.tutorial === true }; // [UPR2b]
  }

  /** [UPR2b] Co-op host switched the tutorial in the briefing: the same mission choice with the new switch (clears the ready flags) */
  #coopTutorial(on) {
    const s = this.#sess();
    if (!s || s.role !== 'host' || this.#isContinueHost()) return;
    const c = this.#choice();
    if (c) this.#coopCall((x) => x.setChoice({ ...c, tutorial: Boolean(on) }));
  }

  #coopCall(fn) {
    const s = this.#sess();
    if (!s) return undefined;
    try { return fn(s); } catch (err) { console.error('[CampaignMenu] co-op call failed', err); return undefined; }
  }

  #allProgress() { return Object.fromEntries(this.#cids().map((cid) => [cid, progress(cid)])); }

  #onCoopSession(session, pending) {
    this.view = 'map';
    if (session.role === 'host') {
      this.#coopCall((s) => s.setHostProgress(this.#allProgress()));
      const c = session.state?.isContinue && session.state?.choice ? session.state.choice : pending?.choice; // loaded save: its mission
      if (c && typeof c === 'object' && this.#cids().includes(c.campaignId)) { // restored session: back to the briefing of the chosen mission
        this.preselect(c.campaignId, c.missionId);
        if (CAMPAIGN_DIFFICULTIES.includes(c.difficulty)) this.difficulty = c.difficulty;
        this.autoBrief = true;
      }
    }
    this.#applyView();
    if (this.loaded) this.#pickSelection(true);
    this.#renderMap(true);
    this.#syncCoop();
  }

  /** The co-op state changed (partner, ready flags, the host's choice / phase, data loaded): redraw what is on screen */
  #syncCoop() {
    const s = this.#sess();
    if (!s || this.disposed || !this.el) return;
    const st = s.state ?? {};
    if (s.role !== 'host') {
      const c = this.#choice();
      if (c && st.phase !== 'lobby') { // the host opened the briefing (CoopSession phase 'briefing' / 'starting')
        const same = this.view === 'briefing' && this.selectedCid === c.campaignId && this.selectedMission === c.missionId && this.difficulty === c.difficulty;
        if (same) { this.#pushBriefingCoop(); return; }
        this.selectedCid = c.campaignId; this.selectedMission = c.missionId; this.difficulty = c.difficulty;
        this.view = 'briefing';
        this.#applyView();
        this.#reopenBriefing();
        return;
      }
      if (this.view === 'briefing') { // the host went back to the map
        this.briefToken++;
        this.view = 'map';
        this.briefing?.close();
        this.#applyView();
      }
      if (this.view === 'map') { this.#pickSelection(); this.#renderMap(true); }
      return;
    }
    // a loaded save (or a resumed session) goes straight to the briefing of its mission – the host cannot pick another one
    if ((this.autoBrief || this.#isContinueHost()) && this.loaded && this.view === 'map' && this.#choice()) {
      this.autoBrief = false;
      this.#applyRestoredChoice();
      this.#openBriefing();
      return;
    }
    if (this.autoBrief && this.loaded && this.view === 'map') {
      this.autoBrief = false;
      this.#applyRestoredChoice();
      this.#openBriefing();
      return;
    }
    if (this.view === 'briefing') this.#pushBriefingCoop();
    else if (this.view === 'map') this.#renderMap();
  }

  /**
   * [UPR2] A restored host session (Next / Retry reload) opens the briefing of the choice it was resumed with: the mission after the
   * one just played (or the same one for Retry), NOT the profile's first unfinished mission – a reset pick would jump to the
   * newest open mission when the host already has later ones unlocked. Without a usable choice: the normal pick.
   */
  #applyRestoredChoice() {
    const c = this.#choice();
    if (!c) { this.#pickSelection(true); return; }
    this.wanted = null;
    this.selectedCid = c.campaignId;
    this.selectedMission = c.missionId;
    this.difficulty = c.difficulty;
  }

  #onCoopLeft() {
    if (this.disposed || !this.el) return;
    this.briefToken++;
    this.autoBrief = false;
    this.briefing?.close();
    this.view = this.coopCtl?.error ? 'coop' : 'map'; // a failure shows its message on the entry screen
    this.#applyView();
    if (this.view === 'map') { this.#pickSelection(true); this.#renderMap(true); }
  }

  #coopBack() {
    this.view = 'map';
    this.#applyView();
    this.#renderMap(true);
  }

  #showCoopEntry() {
    if (!this.coopCtl) return;
    this.#stopPrologue(); // [PRO1]
    this.view = 'coop';
    this.#applyView();
    this.coopCtl.open();
  }

  #leaveCoop() { this.coopCtl?.leave(); }

  /** State of the co-op part of the briefing (null in solo) */
  #coopBriefingView() {
    const s = this.#sess();
    if (!s) return null;
    const st = s.state ?? {};
    const host = s.role === 'host';
    let startKey = null;
    if (host) { try { startKey = s.canStart?.() ?? null; } catch { startKey = null; } }
    return {
      role: host ? 'host' : 'guest',
      partnerHere: !!st.partner,
      partnerHtml: partnerHtml(st.partner),
      myReady: !!(host ? st.ready?.host : st.ready?.guest),
      partnerReady: !!(host ? st.ready?.guest : st.ready?.host),
      startKey: typeof startKey === 'string' ? startKey : null,
      notOpen: !(this.selectedCid && this.selectedMission && isOpen(this.selectedCid, this.selectedMission)), // OWN progress, not the host's
      canStart: Boolean(this.coopOpts?.onStart),
      leaveOnBack: !host || this.#isContinueHost(), // a loaded save cannot go back to the map: Back = leave
      // a loaded save is restored from a fresh page only (as in the MP lobby: LobbyScreen.#needsReload) – the guest must reload first
      needsReload: !host && !!st.isContinue && !this.#canRestore(),
      tutorial: this.#choice()?.tutorial === true, // [UPR2b] the host's published switch (what the mission starts with)
      tutorialLocked: this.#readOnly(),            // [UPR2b] guest / loaded save: shown, not switched
    };
  }

  #canRestore() { try { return canRestoreHere(); } catch { return true; } }

  #pushBriefingCoop() { this.briefing?.setCoop(this.#coopBriefingView()); }

  #raceAccent(d) {
    let c = null;
    try { c = d ? getStats()?.races?.[d.race]?.uiColor?.neon : null; } catch { /* stats not loaded: default accent */ }
    return typeof c === 'string' && COLOR_RE.test(c) ? c : null;
  }

  // ---------- map view ----------

  #applyView() {
    if (!this.el) return;
    for (const v of this.el.querySelectorAll('[data-cmp-view]')) v.hidden = v.dataset.cmpView !== this.view;
  }

  #renderMap(focusSelected = false) {
    const root = this.el?.querySelector('[data-cmp-view="map"]');
    if (!root) return;
    const focusKey = focusSelected ? null : this.#focusKey();
    if (!this.loaded) {
      root.innerHTML = `<h2>${t('campaignUi.title')}</h2><p class="menu-muted">${t('campaignUi.loading')}</p>
        <div class="menu-actions"><button class="menu-btn" data-cmp="back">${t('common.back')}</button></div>`;
      return;
    }
    const cid = this.selectedCid;
    const camps = this.#cids().map((c) => this.#campaignCardHtml(c)).join('');
    const main = cid ? this.#mapHtml(cid) : `<p class="menu-warn">${t('campaignUi.noneAvailable')}</p>`;
    const canBrief = Boolean(cid && this.selectedMission && isOpen(cid, this.selectedMission));
    // [K7] co-op: status strip on top; the guest has no Briefing button (the host opens it for both); Back = leave the session
    const sess = this.#sess();
    const strip = sess ? coopStripHtml(this.coopCtl) : '';
    const backBtn = `<button class="menu-btn" data-cmp="back">${t(sess ? 'campaignUi.coop.leave' : 'common.back')}</button>`;
    const coopBtn = !sess && this.coopCtl ? `<button class="menu-btn" data-cmp="coop">${t('campaignUi.coop.play')}</button>` : '';
    const prologueBtn = sess ? '' : `<button class="menu-btn" data-cmp="prologue">${t('prologue.button')}</button>`; // [PRO1] solo only
    const briefBtn = this.#isGuest() ? '' : `<button class="menu-btn primary" data-cmp="briefing"${canBrief ? '' : ' disabled'}>${t('campaignUi.briefing')}</button>`;
    root.innerHTML = `
      <h2>${t('campaignUi.title')}</h2>
      ${strip}
      <div class="cmp-layout">
        <nav class="cmp-camps" aria-label="${escapeHtml(t('campaignUi.title'))}">${camps}</nav>
        <div class="cmp-main">${main}</div>
      </div>
      <div class="menu-actions">${backBtn}${prologueBtn}${coopBtn}${briefBtn}</div>`;
    if (focusSelected) {
      const sel = this.selectedMission && root.querySelector(`[data-mission="${CSS.escape(this.selectedMission)}"]`);
      (sel ?? root.querySelector('[data-cmp="briefing"]:not(:disabled)'))?.focus({ preventScroll: true });
    } else this.#restoreFocus(root, focusKey);
  }

  #campaignCardHtml(cid) {
    const d = this.#campaign(cid);
    const locked = !d;
    const accent = this.#raceAccent(d);
    const p = this.#progressOf(cid);
    const done = d ? d.missions.filter((m) => m.file && p.done[m.id]).length : 0;
    const meta = locked ? t('campaignUi.campaignLocked') : t('campaignUi.progress', { done, total: d.missions.filter((m) => m.file).length });
    // [UPR2b] beginning of the game: the recommended campaign is marked, the others are dimmed (still clickable, with a question)
    const rec = !locked && this.#recommendHolds() ? (cid === TUTORIAL.recommendedCampaign ? 'yes' : 'other') : null;
    const style = [accent ? `--cmp-accent:${accent}` : '', rec === 'other' ? `opacity:${TUTORIAL.otherCampaignOpacity}` : ''].filter(Boolean).join(';');
    return `<button class="cmp-camp" data-campaign="${escapeHtml(cid)}" aria-pressed="${cid === this.selectedCid}"
        ${locked ? 'disabled' : ''}${rec ? ` data-recommend="${rec}"` : ''}${style ? ` style="${style}"` : ''}>
      <span class="cmp-camp-title">${escapeHtml(t(d?.titleKey ?? `campaign.${cid}.title`))}</span>
      <span class="cmp-camp-desc">${escapeHtml(t(`campaign.${cid}.desc`))}</span>
      <span class="cmp-camp-meta">${escapeHtml(meta)}</span>
    </button>`;
  }

  #mapHtml(cid) {
    const d = this.#campaign(cid);
    const p = this.#progressOf(cid);
    const accent = this.#raceAccent(d);
    const nodes = d.missions.map((m, i) => this.#nodeHtml(cid, m, i, p));
    const rows = [];
    for (let i = 0; i < nodes.length; i += MAP_COLUMNS) {
      // [C1-4] a full row followed by another row gets a link from its last node to the first node below (CSS .cmp-row[data-link])
      const last = i + MAP_COLUMNS - 1;
      const link = last + 1 < nodes.length ? ` data-link="${this.#stateOf(d.missions[last], last, p) === 'done' ? 'done' : 'open'}"` : '';
      rows.push(`<div class="cmp-row"${link}>${nodes.slice(i, i + MAP_COLUMNS).join('')}</div>`);
    }
    return `
      <div class="cmp-map" style="--cmp-cols:${MAP_COLUMNS};${accent ? `--cmp-accent:${accent}` : ''}" role="group" aria-label="${escapeHtml(t(d.titleKey ?? `campaign.${cid}.title`))}">${rows.join('')}</div>
      ${this.#detailHtml(cid, d, p)}`;
  }

  #nodeHtml(cid, m, i, p) {
    const best = p.done[m.id]?.difficulty ?? null;
    const state = this.#stateOf(m, i, p);
    const selected = m.id === this.selectedMission;
    const stateText = t(`campaignUi.state.${state}`);
    const title = missionTitle(m.id);
    const pips = best ? `<span class="cmp-pips" data-level="${CAMPAIGN_DIFFICULTIES.indexOf(best) + 1}" title="${escapeHtml(t(`ai.difficulty.${best}`))}">${
      CAMPAIGN_DIFFICULTIES.map((_, k) => `<i${k <= CAMPAIGN_DIFFICULTIES.indexOf(best) ? ' class="on"' : ''}></i>`).join('')}</span>` : '';
    const ro = this.#readOnly() ? ' data-readonly="1" aria-disabled="true"' : ''; // [K7] the guest (and the host of a loaded save) only look
    return `<button class="cmp-node" data-mission="${escapeHtml(m.id)}" data-state="${state}"${state === 'open' && i === p.unlocked ? ' data-current' : ''}${ro}
        aria-pressed="${selected}" aria-label="${escapeHtml(`${i + 1}. ${title} – ${stateText}${best ? `, ${t(`ai.difficulty.${best}`)}` : ''}`)}"
        title="${escapeHtml(stateText)}"${state === 'locked' || state === 'soon' ? ' disabled' : ''}>
      <span class="cmp-node-no">${state === 'done' ? iconHtml('check') : i + 1}</span>
      <span class="cmp-node-title">${escapeHtml(title)}</span>${pips}
    </button>`;
  }

  #detailHtml(cid, d, p) {
    const idx = d.missions.findIndex((m) => m.id === this.selectedMission);
    if (idx < 0) return '';
    const m = d.missions[idx];
    const best = p.done[m.id]?.difficulty ?? null;
    const state = this.#stateOf(m, idx, p);
    const status = best ? t('campaignUi.bestDifficulty', { difficulty: t(`ai.difficulty.${best}`) }) : t(`campaignUi.state.${state}`);
    const guest = this.#isGuest();
    const diffs = CAMPAIGN_DIFFICULTIES.map((k) => `<button class="cmp-diff-btn" data-difficulty="${k}" role="radio"
        aria-checked="${k === this.difficulty}"${this.#readOnly() ? ' data-readonly="1" aria-disabled="true"' : ''}>${t(`ai.difficulty.${k}`)}</button>`).join('');
    // [K7] the guest may not have this mission open: warn (progress of the guest is judged by their OWN progress)
    const warn = guest && this.#choice() && !isOpen(cid, m.id) ? `<span class="menu-warn">${t('campaignUi.notOpen')}</span>` : '';
    return `
      <div class="cmp-detail">
        <div class="cmp-detail-title"><span class="cmp-chip" data-state="${state}">${escapeHtml(status)}</span>
          <strong>${idx + 1}. ${escapeHtml(missionTitle(m.id))}</strong>${warn}</div>
        <div class="cmp-diffs" role="radiogroup" aria-label="${escapeHtml(t('campaignUi.difficulty'))}">
          <span class="row-label">${t('campaignUi.difficulty')}</span>${diffs}</div>
      </div>`;
  }

  // ---------- briefing ----------

  #openBriefing() {
    const cid = this.selectedCid;
    const d = cid && this.#campaign(cid);
    const index = d ? d.missions.findIndex((m) => m.id === this.selectedMission) : -1;
    const keep = this.#isContinueHost(); // loaded save: the mission is the save's, the choice is already set (and not changed)
    if (index < 0 || !d.missions[index].file || (!keep && !isOpen(cid, this.selectedMission)) || !this.briefing) return;
    const sess = this.#sess();
    if (sess) { // [K7] co-op host: the choice goes to the guest, both see the briefing (CoopSession phase 'briefing')
      if (sess.role !== 'host') return;
      const ok = this.#coopCall((s) => {
        s.setHostProgress(this.#allProgress());
        // [UPR2b] tutorial: the host's default for this mission (the briefing switch republishes it)
        if (!keep) s.setChoice({ campaignId: cid, missionId: this.selectedMission, difficulty: this.difficulty, tutorial: isTutorialOn(cid, this.selectedMission) });
        return true;
      });
      if (!ok) return;
    }
    this.view = 'briefing';
    this.#applyView();
    this.#reopenBriefing();
  }

  // Draws the briefing frame and fetches the mission JSON (also after a language change while the briefing is open)
  #reopenBriefing() {
    const cid = this.selectedCid;
    const d = cid && this.#campaign(cid);
    const index = d ? d.missions.findIndex((m) => m.id === this.selectedMission) : -1;
    if (index < 0 || !this.briefing) { this.view = 'map'; this.#applyView(); return; }
    const entry = d.missions[index];
    const token = ++this.briefToken;
    this.briefing.open({ campaignId: cid, entry, index, difficulty: this.difficulty });
    this.#pushBriefingCoop(); // [K7] co-op part (null in solo)
    Promise.resolve(this.loadMission(cid, entry)).catch(() => null).then((mission) => {
      if (this.disposed || token !== this.briefToken || !this.briefing) return;
      this.briefing.setMission(mission && typeof mission === 'object' ? mission : null);
    });
  }

  #backFromBriefing() {
    const sess = this.#sess();
    if (sess && (sess.role !== 'host' || this.#isContinueHost())) { this.#leaveCoop(); return; } // [K7] guest / loaded save: Back = leave
    if (sess) this.#coopCall((s) => { s.setReady?.(false); s.setChoice(null); }); // [K7] host: both return to the map
    this.briefToken++;
    this.view = 'map';
    this.briefing?.close();
    this.#applyView();
    this.#renderMap(true);
  }

  // ---------- events ----------

  #click(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled || !this.el?.contains(btn)) return;
    if (btn.closest('[data-cmp-view="briefing"], [data-cmp-view="coop"]')) return; // the Briefing / CoopLobby handle their own buttons
    const ds = btn.dataset;
    if (ds.cmp === 'back') { if (this.#sess()) this.#leaveCoop(); else this.onBack?.(); } // [K7] in a co-op session Back leaves it
    else if (ds.cmp === 'prologue') this.#playPrologue(); // [PRO1]
    else if (ds.cmp === 'coop') this.#showCoopEntry();
    else if (ds.cmp === 'copycode') this.coopCtl?.copyCode();
    else if (ds.cmp === 'coopvis') this.coopCtl?.toggleVisibility(); // [UPR2] public / code-only co-op room
    else if (ds.cmp === 'briefing') this.#openBriefing();
    else if (ds.campaign !== undefined) {
      if (ds.campaign === this.selectedCid) return;
      // [UPR2b] another campaign than the recommended (tutorial) one at the beginning: ask first
      if (this.#asksForCampaign(ds.campaign)) { this.#confirmCampaign(ds.campaign); return; }
      this.#selectCampaign(ds.campaign);
    } else if (ds.mission !== undefined) {
      if (this.#readOnly()) return; // [K7] read-only for the guest and for the host of a loaded save
      if (ds.mission === this.selectedMission) { this.#openBriefing(); return; } // second click / Enter on the selected node
      this.selectedMission = ds.mission;
      this.#renderMap();
    } else if (ds.difficulty !== undefined) {
      if (this.#readOnly()) return; // [K7]
      this.difficulty = ds.difficulty;
      setDifficulty(ds.difficulty);
      this.#renderMap();
    }
  }

  #selectCampaign(cid) {
    this.selectedCid = cid;
    this.selectedMission = null;
    this.#pickSelection(true);
    this.#renderMap();
  }

  // ---------- [UPR2b] recommended first campaign ----------

  /** The beginning of the game: the recommended campaign exists and its recommended mission is not won yet (own progress) */
  #recommendHolds() {
    const rc = TUTORIAL.recommendedCampaign;
    return !!this.#campaign(rc) && !progress(rc).done[TUTORIAL.recommendedMission];
  }

  #asksForCampaign(cid) {
    return !this.otherCampaignOk && !this.#readOnly() && cid !== TUTORIAL.recommendedCampaign && this.#recommendHolds();
  }

  /** "The Mercury tutorial campaign is recommended first": OK = go to the chosen campaign, Back = stay */
  async #confirmCampaign(cid) {
    const ok = await confirmDialog({
      messageKey: 'campaignUi.tutorial.recommend', confirmKey: 'campaignUi.tutorial.recommendOk', cancelKey: 'common.back',
    });
    if (this.disposed || !this.el || this.view !== 'map') return;
    if (ok && !this.#locked(cid)) {
      this.otherCampaignOk = true;
      this.#selectCampaign(cid);
    }
    this.el.querySelector(`[data-campaign="${CSS.escape(ok ? cid : this.selectedCid ?? '')}"]`)?.focus({ preventScroll: true });
  }

  #key(e) {
    if (!this.isOpenNow || !this.el || this.el.closest('[hidden]') || e.defaultPrevented) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (this.view === 'briefing') this.#backFromBriefing();
      else if (this.view === 'coop') { if (this.coopCtl?.phase === 'entry') this.#coopBack(); else this.coopCtl?.open(); } // [K7] form → entry → map
      else if (this.#sess()) this.#leaveCoop();
      else this.onBack?.();
      return;
    }
    if (this.view !== 'map') return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    const cur = document.activeElement;
    const group = cur?.closest?.('.cmp-camps, .cmp-map, .cmp-diffs');
    if (!group || !this.el.contains(group)) return;
    const items = [...group.querySelectorAll('button')];
    const from = items.indexOf(cur);
    if (from < 0) return;
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if (vertical && group.classList.contains('cmp-diffs')) return; // the difficulty row is horizontal only
    // route map: Up / Down jump a whole row (a locked node there = stay); elsewhere one item, locked (disabled) items are skipped
    const jump = vertical && group.classList.contains('cmp-map') ? MAP_COLUMNS : 1;
    let i = from + step * jump;
    if (jump === 1) while (i >= 0 && i < items.length && items[i].disabled) i += step;
    const target = items[i];
    if (target && !target.disabled) { target.focus(); e.preventDefault(); }
  }

  // ---------- focus kept over a redraw ----------

  #focusKey() {
    const a = document.activeElement;
    if (!a || !this.el?.contains(a)) return null;
    for (const attr of FOCUS_ATTRS) if (a.hasAttribute(attr)) return [attr, a.getAttribute(attr)];
    return null;
  }

  #restoreFocus(root, key) {
    if (!key) return;
    const el = root.querySelector(`[${key[0]}="${CSS.escape(key[1])}"]`);
    if (el && !el.disabled) el.focus({ preventScroll: true });
  }
}
