// STEEL MEN: Crew - main menu (home, settings, credits). Cut down from the RTS MainMenu.js: the title and buttons
// Play / Settings / Credits / Back to STEEL MEN, version bottom right. Esc in a sub-screen = back. Touch friendly:
// large targets (menu.css), readable in landscape and portrait.
// Contract with main.js: callbacks onPlay(session) and onExitToRts(); show(screen) / showError(text) / afterArena(result, opts) /
// dispose(). [C6] Hangar and Workshop are screens of this menu: onPlay gets session = { arenaMode, arenaOptions }
// (arenaOptions carry the active loadout as a balance patch, see docs/notes/c6-workshop.md) or null when the data is not loaded;
// after the round main.js calls afterArena(result) instead of show('home'): rewards, then back where the round was started.
// [C90] Play opens a submenu (screen 'play'): Campaign (disabled until block C91 wires the onCampaign hook) / Solo (the battle
// screen) / Multiplayer (the network game, screen 'net'). The old missions (Missions screen, entry cost, mission reward) are gone.
// [C91] Play -> Campaign opens the campaign screens of this menu (CAMPAIGN_SCREENS: New mercenary while there is none, else the
// campaign map -> mission briefing); MENU.playItems enables the item.
// The onCampaign hook of main.js is still called after the screen opens (optional). Campaign changes re-check the 'state'
// achievements (chapters done).
import { ARENA_MENU, CREW_VERSION, GAME_NAME, GAME_NAME_SEPARATOR, MENU } from '../config.js';
import { HANGAR_BACK, HANGAR_SCREENS } from '../config/loadout.js';   // [C6] until config.js re-exports it
import { PILOT_BACK, PILOT_SCREENS } from '../config/pilots.js';      // [C14] until config.js re-exports it
import { getActivePilot, getArenaSetup, getProgress, onPilotChange, saveArenaSetup, setPilotFactions, updatePilot, updateProgress } from '../core/Profile.js';
import { getAchievements, getProfile, onProgressChange, updateAchievements } from '../core/Profile.js';   // [C33]
import { ACHIEVEMENT_SCREENS } from '../config/achievements.js';                                       // [C33] until config.js re-exports it
import { applyRound, syncFromProfile } from '../achievements/achievements.js';                          // [C33]
import { achievementsNow, loadAchievements } from '../achievements/data.js';
import { AchievementToast } from './AchievementToast.js';
import { AchievementsScreen } from './AchievementsScreen.js';
import { roundAward } from '../progression/award.js';            // [C15] pilot XP after a round
import { applyXp } from '../progression/progression.js';
import { awardWorthShowing, closeXpSummary, showXpSummary } from './PilotXpSummary.js';
import { summarize } from '../loadout/loadout.js';
import { buildSession } from '../loadout/session.js';   // [C90] moved out of the removed missions.js
import { activeUsable, addRoundCredits, recordDefenseWave } from '../loadout/progress.js';
import { roundCredits } from '../progression/credits.js';   // [C22] credits of a Solo / Multiplayer round
import { defenseGameAward, isDefenseResult } from '../progression/defense.js';   // [C26] Defense rewards
import { isHunterResult, recordHunterWave } from '../progression/hunter.js';   // [C105] Monster Hunter's own wave record
import { onLanguageChange, t } from '../i18n/i18n.js';
import { ensureHangarData, hangarDataNow } from './HangarContext.js';
import { HangarScreen } from './HangarScreen.js';
import { SettingsScreen } from './SettingsScreen.js';
import { WorkshopScreen } from './WorkshopScreen.js';
import { NetScreen } from './NetScreen.js';   // [C7]
import { defenseOptions, defenseOptionsHtml } from './defenseOptions.js';   // [C78] Defense check boxes
import { factionName, savedLoadoutName } from './HangarFormat.js';
import { validateLoadout } from '../loadout/loadout.js';   // [C67] saved slots as respawn choices
import { buildBalancePatch } from '../loadout/convert.js';
import { LOADOUT_IDS } from '../config/loadout.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';    // [C67] cosmetics of the saved loadouts (review S5)
import { repairCosmetics } from '../cosmetics/loadout.js';
import { PilotCreateScreen } from './PilotCreateScreen.js';   // [C14]
import { PilotSkillsScreen } from './PilotSkillsScreen.js';   // [C16]
import { PilotsScreen } from './PilotsScreen.js';             // [C14]
import { pilotCardHtml } from './PilotFormat.js';             // [C14]
import { COSMETICS_BACK, COSMETICS_SCREENS } from '../config/cosmetics.js';   // [C18] until config.js re-exports it
import { CosmeticsScreen } from './CosmeticsScreen.js';                        // [C18]
import { setMatchCosmetics } from '../cosmetics/matchCosmetics.js';
import { netCosmetics, soloMaxEnemies } from '../net/matchSetup.js';
import { arenaChoiceIds, choiceArenas, hasArenaChoice, keepArenaChoice, pickArena, RANDOM_ARENA, MODE } from '../sim/match.js';   // [C29a] map choice, [C105] MODE.HUNTER
import { arenaDataNow, arenaName, loadArenasData } from './ArenaDataCache.js';
import { CAMPAIGN_BACK, CAMPAIGN_MENU, CAMPAIGN_SCREENS } from '../config.js';   // [C91]
import { PRACTICE_MENU } from '../config.js';   // [C135] Practice
import { getCampaign, onCampaignChange, updateCampaign } from '../core/Profile.js';       // [C91] [C92] mission results
import { campaignStarted } from '../campaign/save.js';
import { CampaignScreen } from './CampaignScreen.js';
import { loadVoteRules, openSoloVote } from './SteelfrontVoteDialog.js';   // [C128] Steelfront faction vote (solo)
import { STEELFRONT_SETUP } from '../config/steelfront.js';   // [C128] solo team size (re-export in src/config.js: coordinator)
import { CampaignCreateScreen } from './CampaignCreateScreen.js';
import { CampaignBriefingScreen } from './CampaignBriefingScreen.js';
import { CampaignResultScreen } from './CampaignResultScreen.js';                     // [C92] mission result
import { buildMissionSession } from '../campaign/missionSession.js';
import { closeStoryUi, loadStoryUi, missionChoice, missionEnding } from '../campaign/missionHooks.js';   // [C101] missionEnding; [C101 review] closeStoryUi
import { applyMissionResult } from '../campaign/progress.js';
import { getMission } from '../campaign/campaign.js';
import { campaignNow } from '../campaign/data.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * [C29a] Most bots of a single-player round on a map choice of `mode`: the smallest soloMaxEnemies over the maps the choice
 * may end on (RANDOM_ARENA: all of the mode), null while any of their arena data is not loaded (the menu range applies).
 */
function choiceSoloMax(balance, mode, choice) {
  let max = Infinity;
  for (const id of arenaChoiceIds(balance, mode, choice)) {
    const a = arenaDataNow(id);
    if (!a) return null;
    max = Math.min(max, soloMaxEnemies(balance, mode, a));
  }
  return Number.isFinite(max) ? max : null;
}

/** [C26] balance.modes id of Defense (co-op against monster waves) */
const DEFENSE_MODE = 'defense';
/** [C105] balance.modes id of Monster Hunter (co-op like Defense: bot allies, difficulty, its own check boxes) */
const HUNTER_MODE = MODE.HUNTER;
const isCoopMode = (mode) => mode === DEFENSE_MODE || mode === HUNTER_MODE;
/** [C26] Bot allies of the saved battle setup (Profile cleanArena keeps them in ARENA_MENU.allies range), clamped */
function defenseAllies(setup) {
  const r = ARENA_MENU.allies;
  return Number.isInteger(setup?.allies) ? Math.min(r.max, Math.max(r.min, setup.allies)) : r.default;
}

/** [C67] balance.modes id of the team deathmatch (reinforcements, respawn by lift) */
const TDM_MODE = 'tdm';
/** [C123] balance.modes id of Steelfront (teams of up to 4, structures, lanes; start kit for everybody) */
const STEELFRONT_MODE = 'steelfront';
/** [C67] Balance id of saved slot i as a respawn choice (crew_player_s1..) */
const tdmChoiceId = (i) => `${LOADOUT_IDS.playerMech}_s${i + 1}`;

/**
 * [C67] Team deathmatch session: team size = the saved bot allies + the player (the allies row of the battle screen),
 * difficulty, and the valid saved workshop slots as loadout choices of a respawn (balance patch entries crew_player_s<n>,
 * options.playerChoices; choiceLoadouts / choiceNames feed the respawn screen tiles, choice 0 = the active loadout).
 */
function withTdmChoices(session, catalog, progress, setup, cosmetics = null) {
  const opts = { ...session.arenaOptions, teamSize: defenseAllies(setup) + 1, difficulty: setup.difficulty };
  const entries = [];
  const loadouts = [activeUsable(progress, catalog) ? progress.active : null];
  const names = [t('respawn.active')];
  (progress.slots ?? []).forEach((s, i) => {
    if (!s || !validateLoadout(catalog, s, { owned: progress.owned }).ok) return;
    entries.push({ id: tdmChoiceId(i), loadout: s });
    loadouts.push(s);
    names.push(savedLoadoutName(catalog, s, i));
  });
  const { patch } = buildBalancePatch(catalog, entries);
  const ids = entries.map((e) => e.id).filter((id) => patch.mechs[id]);
  if (ids.length > 0) {
    const base = opts.balancePatch ?? { mechs: {}, weapons: {} };
    opts.balancePatch = { mechs: { ...base.mechs, ...patch.mechs }, weapons: { ...base.weapons, ...patch.weapons } };
    opts.playerChoices = ids;
  }
  // tiles line up with the choices only when every slot built (a skipped one would shift them): else names / roles from data
  if (ids.length === entries.length) { opts.choiceLoadouts = loadouts; opts.choiceNames = names; }
  // review S5: each saved loadout wears its own cosmetics (the view looks them up by the mech's current balance id)
  const worn = { ...(opts.cosmetics ?? {}) };
  for (const e of entries) {
    if (!patch.mechs[e.id] || !e.loadout.cosmetics) continue;
    const c = cosmetics ? repairCosmetics(cosmetics, e.loadout.cosmetics, { faction: e.loadout.faction }).cosmetics
      : cleanCosmeticsShape(e.loadout.cosmetics);
    if (c) worn[e.id] = c;
  }
  if (Object.keys(worn).length > 0) opts.cosmetics = worn;
  return { ...session, arenaOptions: opts };
}

export class MainMenu {
  /**
   * @param {HTMLElement} el  the #menu element
   * @param {{onPlay: () => void, onExitToRts: () => void, onCampaign?: () => void}} opts
   *   [C90] onCampaign = the hook of Play -> Campaign (block C91); the item stays disabled while MENU.playItems says so
   */
  constructor(el, { onPlay, onExitToRts, onCampaign = null } = {}) {
    this.el = el;
    this.onPlay = onPlay;
    this.onExitToRts = onExitToRts;
    this.onCampaign = onCampaign;   // [C90] hook for C91
    this.screen = MENU.defaultScreen;
    this.error = '';
    this.busy = false;     // the arena is being loaded: Play is disabled
    this.settingsScreen = null;
    this.hangarScreens = null;   // [C6] { hangar, workshop, net, ... } (screens of src/ui/Hangar*.js, Workshop*.js, ...)
    this.netPending = false;     // [C7] the running round is a network match (NetScreen onStart)
    this.campaignPending = null;  // [C92] the running round is a campaign mission: { mission, session }
    this.campaignLast = null;     // [C92] the last mission played (Retry on the result screen)
    this.hangarReturn = null;     // [C135] screen the hangar's Back / Esc returns to (Practice), null = HANGAR_BACK (home)
    this.onElClick = (e) => this.#onClick(e);
    this.onKeyDown = (e) => this.#onKey(e);
    el.addEventListener('click', this.onElClick);
    window.addEventListener('keydown', this.onKeyDown);
    // [C96 QA] a pointer lock the arena asked for just before it closed may be granted after it (the renderer's canvas stays in
    // the page, hidden): while the menu shows, any lock is released at once - else the first click in the menu goes to the
    // hidden canvas (QA: the first tap on a mission of the campaign map after a mission did nothing)
    this.onLockChange = () => { if (!this.el.hidden && document.pointerLockElement) document.exitPointerLock?.(); };
    document.addEventListener('pointerlockchange', this.onLockChange);
    this.offLanguage = onLanguageChange(() => this.#render());
    this.offPilots = onPilotChange(() => this.#renderPilotCard());   // [C14]
    this.disposed = false;
    // [C33] achievements: toasts over the menu (a click opens the Achievements screen); kind 'state' follows the progress
    // (parts bought, wave record, pilot switch, import) and is checked once the data is loaded (retroactive)
    this.toast = new AchievementToast({ host: document.body, onOpen: () => this.show('achievements') });
    this.syncQueued = false;
    this.offProgress = onProgressChange(() => this.#queueAchievementSync());
    this.offCampaign = onCampaignChange(() => this.#queueAchievementSync());   // [C91] chapters done -> campaign achievements
    loadAchievements().then(() => { if (!this.disposed) this.#syncAchievements(); });
    this.#render();
    // [C14] the catalog tells the pilots which factions exist; without a pilot the New pilot screen opens by itself (#pilotGate)
    ensureHangarData().then((d) => {
      if (this.disposed) return;
      setPilotFactions(d.catalog.factionIds, d.catalog.config.start.faction);
      this.#renderPilotCard();
      if (!this.el.hidden) this.show(this.screen);
    }).catch(() => {});
  }

  /** [C14] No pilot yet (and the data is loaded): every screen becomes New pilot, there is no way back until a pilot exists */
  #pilotGate(screen) {
    if (!screen || screen === 'pilotCreate' || !hangarDataNow() || getActivePilot()) return screen;
    this.hangarScreens?.pilotCreate.setSlot(0);
    return 'pilotCreate';
  }

  /** [C14] Opens New pilot for a slot (Pilots screen: an empty or just reset slot) */
  #openCreate(slot) {
    this.hangarScreens?.pilotCreate.setSlot(slot);
    this.show('pilotCreate');
  }

  /** [C14] The pilot card of the home screen */
  #renderPilotCard() {
    const el = this.el.querySelector('[data-role="pilot-card"]');
    if (el) el.innerHTML = pilotCardHtml(getActivePilot(), hangarDataNow()?.catalog ?? null, hangarDataNow()?.progression ?? null);
  }

  /** Switches the visible screen ('home' | 'play' | 'battle' | 'settings' | 'credits' | a hangar-group screen); false hides the whole menu */
  show(screen = this.screen) {
    screen = this.#pilotGate(screen);   // [C14]
    const prev = this.screen;
    this.el.hidden = !screen;
    this.toast?.setPaused(!screen);   // [C33] no achievement toast during a match: the queue waits for the menu
    if (!screen) { this.#syncHangarScreens(null); return; }   // the arena is shown: previews and key listeners of the hangar stop
    this.screen = screen;
    this.el.dataset.screen = screen; // frame width per screen (menu.css)
    for (const s of this.el.querySelectorAll('[data-screen]')) s.hidden = s.dataset.screen !== screen;
    if (screen === 'settings' && prev !== 'settings') this.settingsScreen?.open();
    // [C90 QA] `section[...]`: the menu root itself carries data-screen (= the current screen), so a bare [data-screen] hits it too
    if (screen === 'credits') this.el.querySelector('section[data-screen="credits"] [data-action="home"]')?.focus();
    // [C90] Play submenu: focus on the first item that can be chosen (keyboard / gamepad go on from there; Campaign is disabled)
    if (screen === MENU.playScreen && prev !== MENU.playScreen) this.el.querySelector(`section[data-screen="${MENU.playScreen}"] button:not(:disabled)`)?.focus();
    this.#syncHangarScreens(screen);
    if (screen === 'battle') ensureHangarData().then(() => { if (this.screen === 'battle') { this.#renderBattle(); this.#loadBattleArenas(); } }).catch(() => {});   // [C6] loadout line, [C29a] maps
    if (screen === PRACTICE_MENU.screen) {   // [C135] the loadout line once the hangar data is there, focus on Start
      const focus = prev !== screen;
      const startBtn = () => this.el.querySelector(`section[data-screen="${PRACTICE_MENU.screen}"] [data-action="practiceStart"]`);
      if (focus) startBtn()?.focus();
      ensureHangarData().then(() => {
        if (this.screen !== PRACTICE_MENU.screen) return;
        this.#renderPractice();
        if (focus) startBtn()?.focus();
      }).catch(() => {});
    }
  }

  /** [C6] Opens the hangar-group screen named `screen` and closes the others (idempotent); null closes all */
  #syncHangarScreens(screen) {
    if (!this.hangarScreens) return;
    for (const [name, s] of Object.entries(this.hangarScreens)) {
      if (name === screen) { if (!s.isOpen) s.open(); } else if (s.isOpen) s.close();
    }
  }

  /** Error line under the home buttons ('' = none), e.g. the arena module is missing or crashed */
  showError(text) {
    this.error = text ?? '';
    this.#syncError();
  }

  /** Disables Start while the arena is loading (busy) and shows the loading text on it */
  setBusy(busy) {
    this.busy = busy;
    // [C135] the Solo screen's Start and the Practice screen's Start
    for (const btn of this.el.querySelectorAll('[data-action="start"], [data-action="practiceStart"]')) {
      btn.disabled = busy;
      btn.textContent = t(busy ? 'menu.loading' : 'menu.start');
    }
  }

  /**
   * [C6] Called by main.js when the arena has been left (replaces show('home')): result = what the arena passed to onExit
   * (see docs/notes/c6-workshop.md; undefined = no result). The round's rewards are paid, then the menu shows the screen the
   * round was started from ([C90] block brief: network -> Multiplayer 'net', Solo -> the Solo screen 'battle').
   * opts.failed = the arena never started (nothing is paid).
   */
  afterArena(result, { failed = false } = {}) {
    if (document.pointerLockElement) document.exitPointerLock?.();   // [C96 QA] the menu never runs with a locked pointer
    // [C92] a campaign mission: no pilot XP / credits / achievements (the campaign does not touch the pilot); the result
    // goes to the campaign save (applyMissionResult, the choice first), then the result screen
    const mission = this.campaignPending;
    this.campaignPending = null;
    if (mission) {
      this.campaignLast = mission;
      if (failed || !result?.campaign) { this.show(CAMPAIGN_MENU.briefing); return; }
      this.#afterMission(mission.mission, result.campaign);
      return;
    }
    const wasNet = this.netPending || !!result?.net;   // [C7] a network match: back to the net screen
    this.netPending = false;
    // [C90] Multiplayer / Solo; an arena that never started shows home (main.js puts the error line under its buttons)
    // [C135] Practice: back to its own screen, no XP, credits or achievements (training only: user 2026-12-15)
    const practice = !wasNet && result?.mode === PRACTICE_MENU.mode;
    if (practice) { this.show(failed ? MENU.backScreen : PRACTICE_MENU.screen); return; }
    const back = wasNet ? 'net' : (failed ? MENU.backScreen : 'battle');
    if (!failed) this.#evaluateAchievements(result);   // [C33] every path (runs after the rewards below)
    if (!failed && isDefenseResult(result)) {   // [C26] Defense (single player / network): kills + waves, the wave record
      this.show(back);
      this.#awardDefense(result);
      return;
    }
    const award = failed ? null : this.#awardXp(result);   // [C15] XP (network: default difficulty; free targets play: none while freeTargetsXp is false)
    const credits = failed ? null : this.#awardCredits(result);   // [C22] win / loss credits (Solo against bots; network: host and client)
    this.show(back);
    this.#showAward(award, credits);
  }

  /**
   * [C92] A campaign mission ended (Arena roundResult().campaign = { missionId, success, reason, seconds, kills,
   * objectivesDone }): a first success with a choice asks it (C93 screen through missionChoice; default the first option),
   * then applyMissionResult saves it; the result screen shows what happened. A failure changes nothing (Retry / Map).
   */
  async #afterMission(mission, r) {
    const screen = this.hangarScreens?.[CAMPAIGN_MENU.result];
    const data = campaignNow();
    const save = getCampaign();
    const view = { mission, result: r, choice: null, events: null, error: '', ending: null };   // [C101 QA] ending
    const fresh = r.success && data && getMission(data, mission.id) && !save.done.includes(mission.id);
    if (fresh) {
      let option = null;
      if (mission.choice) {
        this.show(CAMPAIGN_MENU.map);   // the menu behind the choice screen (it lies over everything)
        await loadStoryUi();
        option = await missionChoice(mission, { data, save, result: r });
        if (this.disposed) return;
        view.choice = { id: mission.choice, option };
      }
      // [C101] the last mission (outline 9a): after its choice the ending (stay / fly) and the epilogue card (C93
      // showCampaignEnding: epilogue, credits, the finale reward portrait); saved with the result (applyMissionResult ending)
      let ending = null;
      if (data.ending && data.missions[data.missions.length - 1]?.id === mission.id) {
        if (!mission.choice) this.show(CAMPAIGN_MENU.map);
        await loadStoryUi();
        ending = await missionEnding({ data, save });
        if (this.disposed) return;
      }
      let applied = null;
      // [C96] the difficulty it was played on (Arena missionResult; missing = the save's)
      updateCampaign((s) => { applied = applyMissionResult(s, mission.id, { success: true, choice: option ?? undefined, ending: ending ?? undefined, difficulty: r.difficulty ?? undefined, flags: r.flags ?? undefined }, data); return applied.save; });
      view.events = applied?.events ?? null;
      if (applied?.ok && ending && applied.save?.ending === ending) view.ending = ending;   // [C101 QA] shown on the result screen
      if (applied && !applied.ok) {
        view.error = t(`campaign.error.${applied.code}`);
        console.warn(`[crew] campaign: mission ${mission.id} result refused (${applied.code})`);
      }
    } else if (r.success) {
      if (mission.choice) {
        const chosen = save.choices?.[mission.choice];   // a replay: the choice made the first time
        if (chosen) view.choice = { id: mission.choice, option: chosen };
      }
      // [C96] a replay that succeeded: only the mission's difficulty record may rise (campaign_hard)
      if (data && getMission(data, mission.id)) {
        let applied = null;   // [C98 parley] + its flags
        updateCampaign((s) => { applied = applyMissionResult(s, mission.id, { success: true, difficulty: r.difficulty ?? undefined, flags: r.flags ?? undefined }, data); return applied.save; });
        if (applied?.ok) view.events = applied.events;
      }
    }
    screen?.setResult(view);
    this.show(CAMPAIGN_MENU.result);
  }

  /**
   * [C22] Credits of a Solo / Multiplayer round for the active pilot (src/progression/credits.js), added with updateProgress.
   * null = none (no result, round not decided / left, free targets, no pilot, data not loaded).
   */
  #awardCredits(result) {
    const d = hangarDataNow();
    if (!d?.progression || !getActivePilot()) return null;
    const credits = roundCredits(d.progression, result);
    if (credits && credits.net > 0) updateProgress((p) => addRoundCredits(p, credits.net));
    return credits;
  }

  /**
   * [C15] XP of the round for the active pilot: computed (src/progression/award.js) and added with updatePilot.
   * null = nothing to award (no result: the arena never started, no pilot, data not loaded). success = the round was won.
   */
  #awardXp(result) {
    const d = hangarDataNow();
    const pilot = getActivePilot();
    if (!d?.progression || !pilot || !result || typeof result !== 'object') return null;
    const award = roundAward(d.progression, result, { xp: pilot.xp, faction: pilot.faction, catalog: d.catalog });
    if (award && award.xp.total > 0) updatePilot((p) => { p.xp = applyXp(d.progression, p.xp, award.xp.total).xp; });
    return award;
  }

  /**
   * [C26] Defense rewards of the arena visit (src/progression/defense.js defenseGameAward: every game, restarts included):
   * XP to the pilot, credits (never the win / loss credits), the highest-wave record; then the summary dialog.
   */
  #awardDefense(result) {
    const d = hangarDataNow();
    const pilot = getActivePilot();
    if (!d?.progression || !pilot) return;
    const got = defenseGameAward(d.progression, result, { xp: pilot.xp, faction: pilot.faction, catalog: d.catalog });
    if (!got) return;
    if (got.award.xp.total > 0) updatePilot((p) => { p.xp = applyXp(d.progression, p.xp, got.award.xp.total).xp; });
    const record = updateProgress((p) => {
      if (got.credits.net > 0) addRoundCredits(p, got.credits.net);
      // [C105] Monster Hunter keeps its own record (progress.hunter.bestWave)
      return isHunterResult(result) ? recordHunterWave(p, got.summary.wave) : recordDefenseWave(p, got.summary.wave);
    });
    showXpSummary({ award: got.award, credits: got.credits, catalog: d.catalog ?? null,
      defense: { summary: got.summary, record, games: got.games,
        titleKey: isHunterResult(result) ? 'mode.hunter' : undefined } });   // [C105 QA] Monster Hunter's own title
  }

  /**
   * [C33] Achievements of the arena visit (src/achievements/achievements.js): counters, round and count kinds, then the profile
   * values (the new wave record, parts). Asynchronous (the data may still load), so it always runs after the
   * rewards afterArena saves synchronously. Nothing for a round that never started (afterArena's failed) or without a result.
   * @param {object} result  Arena.js roundResult
   */
  #evaluateAchievements(result) {
    if (!result || typeof result !== 'object') return;
    loadAchievements().then((data) => {
      if (this.disposed || (data.achievements.length === 0 && Object.keys(data.counters).length === 0)) return;
      const now = new Date().toISOString();
      const round = applyRound(getAchievements(), data, result, { now });
      const state = syncFromProfile(round.state, data, getProfile(), { now });
      updateAchievements(() => state.state);
      this.toast?.push([...round.unlocked, ...state.unlocked]);
    });
  }

  /** [C33] Kind 'state' after a progress change: once per burst of changes (an import or a round saves several at once) */
  #queueAchievementSync() {
    if (this.syncQueued) return;
    this.syncQueued = true;
    queueMicrotask(() => {
      this.syncQueued = false;
      if (!this.disposed) this.#syncAchievements();
    });
  }

  /** [C33] Unlocks the 'state' achievements the profile reaches (saved only when something new unlocked) + their toasts */
  #syncAchievements() {
    const data = achievementsNow();
    if (!data) return;
    const r = syncFromProfile(getAchievements(), data, getProfile(), { now: new Date().toISOString() });
    if (r.unlocked.length === 0) return;
    updateAchievements(() => r.state);
    this.toast?.push(r.unlocked);
  }

  /** [C15] The XP summary dialog over the menu (Solo / Multiplayer), when the round gave anything; [C22] + credits */
  #showAward(award, credits = null) {
    if (awardWorthShowing(award) || credits) showXpSummary({ award, credits, catalog: hangarDataNow()?.catalog ?? null });
  }

  /** [C6] Session for a free round: the battle setup with the active loadout (null when the data is not loaded yet: default mech) */
  #freeSession() {
    const d = hangarDataNow();
    if (!d) return null;
    const progress = getProgress();
    const setup = getArenaSetup();
    const session = buildSession(d.catalog, { loadout: activeUsable(progress, d.catalog) ? progress.active : null, setup, cosmetics: d.cosmetics });
    if (isCoopMode(session.arenaMode)) {   // [C26] Defense ([C105] and Monster Hunter): bot allies 0..3 + the monsters' difficulty
      session.arenaOptions = { ...session.arenaOptions, allies: defenseAllies(setup), difficulty: setup.difficulty,
        ...defenseOptions(setup) };   // [C78] building and upgrades, death wipe, respawn between waves (check boxes)
    }
    if (session.arenaMode === TDM_MODE) Object.assign(session, withTdmChoices(session, d.catalog, progress, setup, d.cosmetics));   // [C67]
    // [C123] Steelfront: team size + difficulty only (every mech plays the start kit: Arena.js builds it, no loadout choices)
    if (session.arenaMode === STEELFRONT_MODE) {
      session.arenaOptions = { ...session.arenaOptions, teamSize: defenseAllies(setup) + 1, difficulty: setup.difficulty };
    }
    // [C67] free battle Elimination: teams always even (bot allies beside the player, match.js balancedRoster)
    if (session.arenaMode === 'duel') session.arenaOptions = { ...session.arenaOptions, balanceTeams: true };
    // [C29a] a mode with a map choice: always a concrete map - "random" is decided here, on every start from the menu
    // (outside the simulation; a restart from the pause keeps the arena's map); bots capped by that map's spawns
    if (hasArenaChoice(d.balance, session.arenaMode)) {
      const arena = pickArena(d.balance, session.arenaMode, setup.arena, Math.random);
      const opts = { ...session.arenaOptions, arena };
      const data = arenaDataNow(arena);
      if (data && Number.isInteger(opts.enemies)) {
        opts.enemies = Math.max(ARENA_MENU.enemies.min, Math.min(opts.enemies, soloMaxEnemies(d.balance, session.arenaMode, data)));
      }
      session.arenaOptions = opts;
    }
    return session;
  }

  /** [C29a] Loads the arena data of the battle mode's maps (bot limits per map), then redraws the battle screen */
  #loadBattleArenas() {
    const d = hangarDataNow();
    const mode = getArenaSetup().mode;
    if (!d || !hasArenaChoice(d.balance, mode)) return;
    const ids = choiceArenas(d.balance, mode);
    if (ids.every((id) => arenaDataNow(id))) return;
    loadArenasData(ids).then(() => { if (!this.disposed && this.screen === 'battle') this.#renderBattle(); })
      .catch((err) => console.warn('[crew] battle: arena data not loaded (menu bot range applies)', err));
  }

  /** [C29a] The map row of the battle screen ('' = the mode has no map choice / the data is not loaded yet) */
  #mapRowHtml(s, choice) {
    const balance = hangarDataNow()?.balance;
    if (!balance || !hasArenaChoice(balance, s.mode)) return '';
    const current = keepArenaChoice(balance, s.mode, s.arena);
    const ids = [RANDOM_ARENA, ...choiceArenas(balance, s.mode)];
    return `<div class="row-label">${t('battle.map')}</div>
      <div class="factions battle-choices">${ids.map((id) => choice('arena', esc(id), id === current, esc(arenaName(id)))).join('')}</div>`;
  }

  // ---- [C128] Steelfront solo: the faction vote (player + bots, src/ui/SteelfrontVoteDialog.js) before the round; the
  // result goes in as arenaOptions.factions (match.factions). Every other mode starts at once as before.
  // Round 3: always 4 v 4 (coordinator after the user's '4v4': the team size row is hidden for Steelfront); the rules load
  // asynchronously - a player who left the Solo screen meanwhile gets no dialog / round.
  #startFree(session) {
    if (session?.arenaMode !== STEELFRONT_MODE) { this.#play(session); return; }
    if (this.sfVote) return;
    const screen0 = this.screen;
    const sf = { ...session, arenaOptions: { ...session.arenaOptions, teamSize: STEELFRONT_SETUP.soloTeamSize } };
    const handle = { close: () => { handle.closed = true; } };   // placeholder while the rules load
    this.sfVote = handle;
    const stale = () => handle.closed || this.disposed || this.screen !== screen0;
    loadVoteRules().then((rules) => {
      if (stale()) { if (this.sfVote === handle) this.sfVote = null; return; }
      if (!rules.factions.length) { this.sfVote = null; this.#play(sf); return; }   // no candidates: data defaults
      this.sfVote = openSoloVote({ catalog: hangarDataNow()?.catalog ?? null, rules, teamSize: STEELFRONT_SETUP.soloTeamSize,
        onCancel: () => { this.sfVote = null; },
        onDone: (factions) => { this.sfVote = null; this.#play({ ...sf, arenaOptions: { ...sf.arenaOptions, factions } }); } });
    }).catch((err) => {
      console.warn('[crew] steelfront vote: data not loaded, default factions', err);
      if (this.sfVote === handle) this.sfVote = null;
      if (!stale()) this.#play(sf);
    });
  }
  // ---- [/C128]

  /**
   * [C18] Starts a round (synchronously: main.js needs the user gesture): first tells the view who wears what - a local session
   * carries arenaOptions.cosmetics (buildSession), a network one the loadouts of its start payload (netCosmetics) - then onPlay.
   */
  #play(session) {
    if (session?.net) setMatchCosmetics(netCosmetics(session.net.start, hangarDataNow()?.cosmetics ?? null));
    else setMatchCosmetics(session?.arenaOptions?.cosmetics ?? null);
    this.onPlay?.(session);
  }

  /** [C6] One line on the battle screen: the active loadout and a button to the hangar */
  #loadoutLine() {
    const d = hangarDataNow();
    const progress = getProgress();
    const s = d && progress.active ? summarize(d.catalog, progress.active) : null;
    const text = s ? `${factionName(d.catalog, s.faction)} · ${t('loadout.stat.power')} ${s.power}` : t('hangar.loading');
    return `<div class="battle-loadout"><span>${t('battle.loadout')}: <b>${text}</b></span>
      <button class="menu-btn" data-action="hangar">${t('menu.hangar')}</button></div>`;
  }

  /** Battle setup screen: mode (duel / targets / [C26] defense), enemies (duel) or bot allies (defense) and difficulty;
   *  every choice is saved at once */
  #battleHtml() {
    const s = getArenaSetup();
    const A = ARENA_MENU;
    const choice = (attr, value, on, label) => `<button class="faction ${on ? 'on' : ''}" data-${attr}="${value}"><b>${label}</b></button>`;
    const duel = s.mode === 'duel';
    const defense = isCoopMode(s.mode);   // [C26] bot allies + difficulty (of the monsters); [C105] Monster Hunter too
    const hunter = s.mode === HUNTER_MODE;
    // [C67] team size (= the allies setting + the player) + difficulty; [C123] Steelfront the same rows
    const tdm = s.mode === TDM_MODE || s.mode === STEELFRONT_MODE;
    const range = (r) => Array.from({ length: r.max - r.min + 1 }, (_, i) => r.min + i);
    const allies = defenseAllies(s);
    // [C29a] bots: the menu range, capped by the chosen map(s) once their data is loaded (random: the smallest of the mode)
    const balance = hangarDataNow()?.balance;
    const soloMax = balance && hasArenaChoice(balance, s.mode) ? choiceSoloMax(balance, s.mode, keepArenaChoice(balance, s.mode, s.arena)) : null;
    const enemyRange = { min: A.enemies.min, max: Math.max(A.enemies.min, Math.min(A.enemies.max, soloMax ?? A.enemies.max)) };
    const enemies = Math.min(s.enemies, enemyRange.max);
    return `
      <h2>${t('menu.solo')}</h2>
      ${this.#loadoutLine()}
      <div class="row-label">${t('menu.mode')}</div>
      <div class="factions battle-choices">${A.modes.map((m) => choice('mode', m, m === s.mode, t(`menu.mode.${m}`))).join('')}</div>
      ${this.#mapRowHtml(s, choice)}
      <div ${duel || defense || tdm ? '' : 'hidden'}>
        <div ${duel ? '' : 'hidden'}>
          <div class="row-label">${t('menu.enemies')}</div>
          <div class="factions battle-choices">${range(enemyRange).map((n) => choice('enemies', n, n === enemies, n)).join('')}</div>
        </div>
        <div ${(defense || tdm) && s.mode !== STEELFRONT_MODE /* [C128] Steelfront is always 4 v 4 */ ? '' : 'hidden'}>
          <div class="row-label">${t(tdm ? 'tdm.menu.teamSize' : 'menu.allies')}</div>
          <div class="factions battle-choices">${range(A.allies).map((n) => choice('allies', n, n === allies, tdm ? n + 1 : n)).join('')}</div>
        </div>
        <div class="row-label">${t('menu.difficulty')}</div>
        <div class="factions battle-choices">${A.difficulties.map((d) => choice('difficulty', d, d === s.difficulty, t(`menu.difficulty.${d}`))).join('')}</div>
      </div>
      ${defense ? defenseOptionsHtml(defenseOptions(s), false, 'data-defense-opt', hunter) : ''}
      <div class="menu-actions">
        <button class="menu-btn" data-action="play">${t('common.back')}</button>
        <button class="menu-btn primary" data-action="start" ${this.busy ? 'disabled' : ''}>${t(this.busy ? 'menu.loading' : 'menu.start')}</button>
      </div>`;
  }

  #renderBattle() {
    const el = this.el.querySelector('[data-screen="battle"]');
    if (el) el.innerHTML = this.#battleHtml();
  }

  /**
   * [C135] Practice screen (Play -> Practice, user 2026-12-15): only the loadout and Start - no mode, difficulty, enemies or
   * map (balance.modes.practice decides everything; single player only)
   */
  #practiceHtml() {
    return `
      <h2>${t('menu.practice')}</h2>
      <p class="practice-hint">${t('practice.hint')}</p>
      ${this.#loadoutLine()}
      <div class="menu-actions">
        <button class="menu-btn" data-action="play">${t('common.back')}</button>
        <button class="menu-btn primary" data-action="practiceStart" ${this.busy ? 'disabled' : ''}>${t(this.busy ? 'menu.loading' : 'menu.start')}</button>
      </div>`;
  }

  #renderPractice() {
    const el = this.el.querySelector(`section[data-screen="${PRACTICE_MENU.screen}"]`);
    if (el) el.innerHTML = this.#practiceHtml();
  }

  /**
   * [C135] Session of a Practice round: the active loadout; while the hangar data is not loaded the mode's default mech
   * (never null: main.js would fall back to the Solo screen's mode)
   */
  #practiceSession() {
    const d = hangarDataNow();
    if (!d) return { arenaMode: PRACTICE_MENU.mode, arenaOptions: {} };
    const progress = getProgress();
    return buildSession(d.catalog, { loadout: activeUsable(progress, d.catalog) ? progress.active : null,
      setup: { mode: PRACTICE_MENU.mode }, cosmetics: d.cosmetics });
  }

  /**
   * [C90] The Play submenu (user 2026-12-12): Campaign / Solo / Multiplayer (MENU.playItems). A disabled item (Campaign until
   * block C91) shows "coming soon" under its label and cannot be focused or clicked.
   */
  #playHtml() {
    const on = (it) => it.enabled;
    const item = (it) => `<button class="menu-btn p9 cmp play-item ${on(it) ? '' : 'soon'}" data-action="${it.action}" ${on(it) ? '' : 'disabled aria-disabled="true"'}>
        <span>${t(it.label)}</span>${on(it) ? '' : `<small class="play-soon">${t('menu.comingSoon')}</small>`}</button>`;
    return `
      <h2>${t('menu.play')}</h2>
      <nav class="menu-home play-items">${MENU.playItems.map(item).join('')}</nav>
      <div class="menu-actions">
        <button class="menu-btn" data-action="home">${t('common.back')}</button>
      </div>`;
  }

  /** [C6] Creates the hangar screens on the first render, binds them to the new section elements on every later one */
  #attachHangar() {
    const section = (name) => this.el.querySelector(`[data-screen="${name}"]`);
    if (this.hangarScreens) {
      for (const name of [...HANGAR_SCREENS, ...PILOT_SCREENS, ...COSMETICS_SCREENS, ...ACHIEVEMENT_SCREENS, ...CAMPAIGN_SCREENS]) this.hangarScreens[name].attach(section(name));   // [C14] pilot screens too, [C18] the shop, [C33] achievements, [C91] campaign
      return;
    }
    const navigate = (screen) => this.show(screen);
    // [C91] campaign: the map opens a mission's briefing
    // [C92] Start mission: the arena session of the mission (synchronously inside the click: main.js needs the gesture)
    const startMission = (mission, script, ctx) => {
      const session = buildMissionSession(ctx?.catalog ?? null, { mission, script: script?.script ?? null, save: getCampaign() });
      if (!session) { console.warn(`[crew] campaign: mission ${mission?.id} cannot be played`); return; }
      closeXpSummary();
      this.campaignPending = { mission, session };
      loadStoryUi();   // C93's choice screen etc. ready by the end of the mission (never rejects)
      this.#play(session);
    };
    const briefing = new CampaignBriefingScreen(section(CAMPAIGN_MENU.briefing), { navigate, onStart: startMission });
    const openBriefing = (id) => { briefing.setMission(id); this.show(CAMPAIGN_MENU.briefing); };
    // [C92] the result after a mission; Retry = the same session again
    const result = new CampaignResultScreen(section(CAMPAIGN_MENU.result), {
      navigate,
      onRetry: () => {
        const last = this.campaignLast;
        if (!last) return;
        this.campaignPending = last;
        this.#play(last.session);
      },
    });
    // [C90] Multiplayer: its Back leads to the Play submenu (NetScreen navigates to 'home')
    const netNavigate = (screen) => this.show(screen === MENU.backScreen ? MENU.playScreen : screen);
    this.hangarScreens = {
      // [C135] opened from the Practice screen: its Back leads there again (hangarReturn)
      hangar: new HangarScreen(section('hangar'), { navigate: (s) => this.show(s === MENU.backScreen && this.hangarReturn ? this.hangarReturn : s) }),
      workshop: new WorkshopScreen(section('workshop'), { navigate }),
      // [C7] network game ([C90] Play -> Multiplayer): its close() outside a match leaves the room, so it lives in the same open / close group
      // [C45] closeXpSummary: the last round's summary left open in the lobby must not stay over the next match
      net: new NetScreen(section('net'), { navigate: netNavigate, onStart: (net) => { closeXpSummary(); this.netPending = true; this.#play({ net }); } }),   // [C18] #play: cosmetics of the payload to the view
      // [C14] pilots: the same open / close group (one screen open at a time)
      pilots: new PilotsScreen(section('pilots'), { navigate, onCreate: (slot) => this.#openCreate(slot) }),
      pilotCreate: new PilotCreateScreen(section('pilotCreate'), { navigate }),
      pilotSkills: new PilotSkillsScreen(section('pilotSkills'), { navigate }),   // [C16] pilot skills
      cosmetics: new CosmeticsScreen(section('cosmetics'), { navigate }),   // [C18] the cosmetics shop
      achievements: new AchievementsScreen(section('achievements'), { navigate }),   // [C33]
      [CAMPAIGN_MENU.map]: new CampaignScreen(section(CAMPAIGN_MENU.map), { navigate, openBriefing }),   // [C91]
      [CAMPAIGN_MENU.create]: new CampaignCreateScreen(section(CAMPAIGN_MENU.create), { navigate }),
      [CAMPAIGN_MENU.briefing]: briefing,
      [CAMPAIGN_MENU.result]: result,   // [C92]
    };
  }

  #syncError() {
    const line = this.el.querySelector('[data-role="error"]');
    if (!line) return;
    line.textContent = this.error;
    line.hidden = !this.error;
  }

  #render() {
    const [brand, ...rest] = GAME_NAME.split(GAME_NAME_SEPARATOR);
    const sub = rest.join(GAME_NAME_SEPARATOR);
    this.el.innerHTML = `
      <div class="menu-bg"></div>
      <div class="menu-content">
        <div class="menu-frame p9 sym">
        <header class="menu-title">
          <h1>${esc(brand)}${sub ? `<span class="menu-title-crew">${esc(sub)}</span>` : ''}</h1>
          <p>${t('menu.title.tagline')}</p>
        </header>

        <nav class="menu-home" data-screen="home">
          <button class="pilot-card" data-action="pilots" data-role="pilot-card" aria-label="${esc(t('pilot.title'))}">${pilotCardHtml(getActivePilot(), hangarDataNow()?.catalog ?? null, hangarDataNow()?.progression ?? null)}</button>
          <button class="menu-btn p9 cmp primary" data-action="hangar">${t('menu.hangar')}</button>
          <button class="menu-btn p9 cmp" data-action="cosmetics">${t('menu.cosmetics')}</button>
          <button class="menu-btn p9 cmp" data-action="play">${t('menu.play')}</button>
          <button class="menu-btn p9 cmp" data-action="achievements">${t('menu.achievements')}</button>
          <button class="menu-btn p9 cmp" data-action="settings">${t('menu.settings')}</button>
          <button class="menu-btn p9 cmp" data-action="credits">${t('menu.credits')}</button>
          <button class="menu-btn p9 cmp" data-action="rts">${t('menu.backToRts')}</button>
          <small class="menu-warn menu-error" data-role="error" role="alert" hidden></small>
          <small class="menu-version">${t('menu.version', { v: CREW_VERSION })}</small>
        </nav>

        <section class="menu-card play" data-screen="play">${this.#playHtml()}</section>
        <section class="menu-card battle" data-screen="battle"></section>
        <section class="menu-card battle practice" data-screen="${PRACTICE_MENU.screen}"></section>

        <section class="menu-card hangar" data-screen="hangar"></section>
        <section class="menu-card hangar" data-screen="workshop"></section>
        <section class="menu-card net" data-screen="net"></section>
        <section class="menu-card pilots" data-screen="pilots"></section>
        <section class="menu-card pilots" data-screen="pilotCreate"></section>
        <section class="menu-card hangar pilots" data-screen="pilotSkills"></section>
        <section class="menu-card hangar cosmetics" data-screen="cosmetics"></section>
        <section class="menu-card ach" data-screen="achievements"></section>
        <section class="menu-card cmp" data-screen="campaign"></section>
        <section class="menu-card cmp" data-screen="campaignCreate"></section>
        <section class="menu-card cmp" data-screen="campaignBriefing"></section>
        <section class="menu-card cmp" data-screen="campaignResult"></section>

        <section class="menu-card settings" data-screen="settings"></section>

        <section class="menu-card credits" data-screen="credits">
          <h2>${t('credits.title')}</h2>
          <p class="credits-line">${t('credits.idea')}</p>
          <p class="credits-line">${t('credits.creator')}</p>
          <div class="menu-actions">
            <button class="menu-btn" data-action="home">${t('common.back')}</button>
          </div>
        </section>
        </div>
      </div>`;
    const settingsEl = this.el.querySelector('[data-screen="settings"]');
    if (this.settingsScreen) this.settingsScreen.attach(settingsEl);
    else this.settingsScreen = new SettingsScreen(settingsEl, { onBack: () => this.show(MENU.backScreen) });
    this.#attachHangar();
    this.#renderBattle();
    this.#renderPractice();   // [C135]
    this.#syncError();
    this.show(this.screen);
  }

  #onClick(e) {
    // [C78] Defense check boxes (a click on the box; its label forwards the click): saved at once, deathWipe greys out
    const opt = e.target.closest?.('input[data-defense-opt]');
    if (opt) {
      saveArenaSetup({ [opt.dataset.defenseOpt]: opt.checked === true });
      this.#renderBattle();
      return;
    }
    const btn = e.target.closest('button');
    const d = btn?.dataset ?? {};
    const action = d.action;
    if (d.mode !== undefined) {
      // [C29a] the map choice stays when the new mode offers it, else random (data not loaded yet: checked at start)
      const balance = hangarDataNow()?.balance;
      saveArenaSetup(balance ? { mode: d.mode, arena: keepArenaChoice(balance, d.mode, getArenaSetup().arena) } : { mode: d.mode });
      this.#renderBattle();
      this.#loadBattleArenas();
    }
    else if (d.arena !== undefined) { saveArenaSetup({ arena: d.arena }); this.#renderBattle(); }   // [C29a]
    else if (d.enemies !== undefined) { saveArenaSetup({ enemies: Number(d.enemies) }); this.#renderBattle(); }
    else if (d.allies !== undefined) { saveArenaSetup({ allies: Number(d.allies) }); this.#renderBattle(); }   // [C26]
    else if (d.difficulty !== undefined) { saveArenaSetup({ difficulty: d.difficulty }); this.#renderBattle(); }
    else if (action === 'hangar') {   // [C135] remember Practice as the hangar's way back (any other screen: HANGAR_BACK)
      if (this.screen !== 'workshop') this.hangarReturn = this.screen === PRACTICE_MENU.screen ? PRACTICE_MENU.screen : null;
      this.show('hangar');
    }
    else if (action === 'pilots') this.show('pilots');   // [C14]
    else if (action === 'cosmetics') this.show('cosmetics');   // [C18]
    else if (action === 'achievements') this.show('achievements');   // [C33]
    else if (action === 'play') this.show(MENU.playScreen);   // [C90] the Play submenu
    else if (action === 'solo') this.show('battle');          // [C90] Play -> Solo = the battle screen
    else if (action === 'multiplayer') this.show('net');      // [C90] Play -> Multiplayer = the network game (C7)
    else if (action === PRACTICE_MENU.action) this.show(PRACTICE_MENU.screen);   // [C135] Play -> Practice
    else if (action === 'practiceStart') this.#play(this.#practiceSession());   // [C135] synchronously inside the click (as Start)
    else if (action === CAMPAIGN_MENU.playAction) {           // [C91] New mercenary first, then the campaign map; [C90] hook after
      this.show(campaignStarted(getCampaign()) ? CAMPAIGN_MENU.map : CAMPAIGN_MENU.create);
      this.onCampaign?.();
    }
    else if (action === 'start') this.#startFree(this.#freeSession());   // synchronously inside the click: main.js needs the user gesture (audio, fullscreen, gyro)
    else if (action === 'settings') this.show('settings');
    else if (action === 'credits') this.show('credits');
    else if (action === 'rts') this.onExitToRts?.();
    else if (action === 'home') this.show(MENU.backScreen);
  }

  // Esc in a sub-screen = back (a dialog or a key capture in Settings handles Esc before this listener, see SettingsScreen)
  #onKey(e) {
    if (this.el.hidden || e.code !== 'Escape' || e.repeat || e.defaultPrevented) return;
    if (this.screen === 'settings') { e.preventDefault(); this.settingsScreen?.requestLeave(); }
    else if (this.screen === 'pilotCreate' && !getActivePilot()) e.preventDefault();   // [C14] no pilot yet: no way back
    else if (this.screen === 'hangar' && this.hangarReturn) { e.preventDefault(); this.show(this.hangarReturn); }   // [C135] back to Practice
    else if (this.screen !== MENU.backScreen) { e.preventDefault(); this.show(HANGAR_BACK[this.screen] ?? PILOT_BACK[this.screen] ?? COSMETICS_BACK[this.screen] ?? MENU.playBack[this.screen] ?? CAMPAIGN_BACK[this.screen] ?? MENU.backScreen); }   // [C6] workshop -> hangar, [C14] pilot screens, [C90] Solo / Multiplayer -> Play, [C91] campaign screens
  }

  dispose() {
    this.disposed = true;
    this.sfVote?.close();   // [C128] an open Steelfront vote dialog
    this.sfVote = null;
    closeStoryUi();   // [C101 review 1.2] an open choice / ending screen: its key listener and gamepad loop end
    this.el.removeEventListener('click', this.onElClick);
    window.removeEventListener('keydown', this.onKeyDown);
    document.removeEventListener('pointerlockchange', this.onLockChange);   // [C96 QA]
    if (typeof this.offLanguage === 'function') this.offLanguage();
    this.offPilots?.();   // [C14]
    this.offProgress?.();   // [C33]
    this.offCampaign?.();   // [C91]
    this.toast?.dispose();
    this.toast = null;
    this.settingsScreen?.dispose();
    this.settingsScreen = null;
    if (this.hangarScreens) for (const s of Object.values(this.hangarScreens)) s.dispose();   // [C6]
    this.hangarScreens = null;
    this.el.innerHTML = '';
  }
}
