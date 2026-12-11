// STEEL MEN: Crew - main menu (home, settings, credits). Cut down from the RTS MainMenu.js: the title and buttons
// Play / Settings / Credits / Back to STEEL MEN, version bottom right. Esc in a sub-screen = back. Touch friendly:
// large targets (menu.css), readable in landscape and portrait.
// Contract with main.js: callbacks onPlay(session) and onExitToRts(); show(screen) / showError(text) / afterArena(result, opts) /
// dispose(). [C6] Hangar, Missions and Workshop are screens of this menu: onPlay gets session = { arenaMode, arenaOptions, missionId }
// (arenaOptions carry the active loadout as a balance patch, see docs/notes/c6-workshop.md) or null when the data is not loaded;
// after the round main.js calls afterArena(result) instead of show('home'): a mission round pays its reward and opens the hangar.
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
import { buildSession } from '../loadout/missions.js';
import { activeUsable, addRoundCredits, applyMissionResult, beginMission, recordDefenseWave } from '../loadout/progress.js';
import { roundCredits } from '../progression/credits.js';   // [C22] credits of a round outside a mission
import { defenseGameAward, isDefenseResult } from '../progression/defense.js';   // [C26] Defense rewards
import { onLanguageChange, t } from '../i18n/i18n.js';
import { ensureHangarData, hangarDataNow } from './HangarContext.js';
import { HangarMissions } from './HangarMissions.js';
import { HangarScreen } from './HangarScreen.js';
import { SettingsScreen } from './SettingsScreen.js';
import { WorkshopScreen } from './WorkshopScreen.js';
import { NetScreen } from './NetScreen.js';   // [C7]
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
import { arenaChoiceIds, choiceArenas, hasArenaChoice, keepArenaChoice, pickArena, RANDOM_ARENA } from '../sim/match.js';   // [C29a] map choice
import { arenaDataNow, arenaName, loadArenasData } from './ArenaDataCache.js';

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
/** [C26] Bot allies of the saved battle setup (Profile cleanArena keeps them in ARENA_MENU.allies range), clamped */
function defenseAllies(setup) {
  const r = ARENA_MENU.allies;
  return Number.isInteger(setup?.allies) ? Math.min(r.max, Math.max(r.min, setup.allies)) : r.default;
}

/** [C67] balance.modes id of the team deathmatch (reinforcements, respawn by lift) */
const TDM_MODE = 'tdm';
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
   * @param {{onPlay: () => void, onExitToRts: () => void}} opts
   */
  constructor(el, { onPlay, onExitToRts } = {}) {
    this.el = el;
    this.onPlay = onPlay;
    this.onExitToRts = onExitToRts;
    this.screen = MENU.defaultScreen;
    this.error = '';
    this.busy = false;     // the arena is being loaded: Play is disabled
    this.settingsScreen = null;
    this.hangarScreens = null;   // [C6] { hangar, missions, workshop } (screens of src/ui/Hangar*.js, Workshop*.js)
    this.pending = null;         // [C6] the mission whose round is running (entry cost paid, reward due in afterArena)
    this.netPending = false;     // [C7] the running round is a network match (NetScreen onStart)
    this.onElClick = (e) => this.#onClick(e);
    this.onKeyDown = (e) => this.#onKey(e);
    el.addEventListener('click', this.onElClick);
    window.addEventListener('keydown', this.onKeyDown);
    this.offLanguage = onLanguageChange(() => this.#render());
    this.offPilots = onPilotChange(() => this.#renderPilotCard());   // [C14]
    this.disposed = false;
    // [C33] achievements: toasts over the menu (a click opens the Achievements screen); kind 'state' follows the progress
    // (missions done, parts bought, wave record, pilot switch, import) and is checked once the data is loaded (retroactive)
    this.toast = new AchievementToast({ host: document.body, onOpen: () => this.show('achievements') });
    this.syncQueued = false;
    this.offProgress = onProgressChange(() => this.#queueAchievementSync());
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

  /** Switches the visible screen ('home' | 'settings' | 'credits'); false hides the whole menu */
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
    if (screen === 'credits') this.el.querySelector('[data-screen="credits"] [data-action="home"]')?.focus();
    this.#syncHangarScreens(screen);
    if (screen === 'battle') ensureHangarData().then(() => { if (this.screen === 'battle') { this.#renderBattle(); this.#loadBattleArenas(); } }).catch(() => {});   // [C6] loadout line, [C29a] maps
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
    this.hangarScreens?.missions.setBusy(busy);   // [C6]
    const btn = this.el.querySelector('[data-action="start"]');
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = t(busy ? 'menu.loading' : 'menu.start');
  }

  /**
   * [C6] Called by main.js when the arena has been left (replaces show('home')): result = what the arena passed to onExit
   * (see docs/notes/c6-workshop.md; undefined = no result). A mission round pays its reward and the hangar shows it; a free
   * round goes back to the home screen. opts.failed = the arena never started: the entry cost of a mission is paid back.
   */
  afterArena(result, { failed = false } = {}) {
    const mission = this.pending;
    this.pending = null;
    const wasNet = this.netPending || !!result?.net;   // [C7] a network match: back to the net screen, nothing is paid
    this.netPending = false;
    if (!failed) this.#evaluateAchievements(result, mission?.id ?? null);   // [C33] every path (runs after the rewards below)
    if (!failed && isDefenseResult(result)) {   // [C26] Defense (single player / network): kills + waves, the wave record
      this.show(wasNet ? 'net' : 'home');
      this.#awardDefense(result);
      return;
    }
    if (wasNet) {
      const award = failed ? null : this.#awardXp(result);   // [C15] XP for the active pilot (network: default difficulty)
      const credits = failed ? null : this.#awardCredits(result);   // [C22] win / loss credits (host and client)
      this.show('net');
      this.#showAward(award, credits);
      return;
    }
    if (mission && failed) {
      updateProgress((p) => { p.credits += mission.reward.entryCost; });
      this.show('home');
      return;
    }
    if (mission) {
      const reward = updateProgress((p) => applyMissionResult(p, mission, result));
      const award = this.#awardXp(result, { mission: true, success: reward.success, firstClear: reward.firstClear });   // [C15]
      this.hangarScreens?.hangar.showResult({ mission, reward, award });
      this.show('hangar');
      return;
    }
    const award = failed ? null : this.#awardXp(result);   // [C15] free battle (free targets play: none while freeTargetsXp is false)
    const credits = failed ? null : this.#awardCredits(result);   // [C22] free battle against bots: win / loss credits
    this.show('home');
    this.#showAward(award, credits);
  }

  /**
   * [C22] Credits of a round outside a mission for the active pilot (src/progression/credits.js), added with updateProgress.
   * null = none (no result, round not decided / left, free targets, no pilot, data not loaded). Missions never call this.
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
   * null = nothing to award (no result: the arena never started, no pilot, data not loaded). opts = { success, firstClear }
   * of a mission (default: success = the round was won).
   */
  #awardXp(result, opts = {}) {
    const d = hangarDataNow();
    const pilot = getActivePilot();
    if (!d?.progression || !pilot || !result || typeof result !== 'object') return null;
    const award = roundAward(d.progression, result, { xp: pilot.xp, faction: pilot.faction, catalog: d.catalog, ...opts });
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
      return recordDefenseWave(p, got.summary.wave);
    });
    showXpSummary({ award: got.award, credits: got.credits, catalog: d.catalog ?? null,
      defense: { summary: got.summary, record, games: got.games } });
  }

  /**
   * [C33] Achievements of the arena visit (src/achievements/achievements.js): counters, round and count kinds, then the profile
   * values (a mission just done, the new wave record). Asynchronous (the data may still load), so it always runs after the
   * rewards afterArena saves synchronously. Nothing for a round that never started (afterArena's failed) or without a result.
   * @param {object} result  Arena.js roundResult  @param {string | null} mission  id of the mission played
   */
  #evaluateAchievements(result, mission) {
    if (!result || typeof result !== 'object') return;
    loadAchievements().then((data) => {
      if (this.disposed || (data.achievements.length === 0 && Object.keys(data.counters).length === 0)) return;
      const now = new Date().toISOString();
      const round = applyRound(getAchievements(), data, result, { mission, now });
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

  /** [C15] The XP summary dialog over the menu (free battle / network game), when the round gave anything; [C22] + credits */
  #showAward(award, credits = null) {
    if (awardWorthShowing(award) || credits) showXpSummary({ award, credits, catalog: hangarDataNow()?.catalog ?? null });
  }

  /** [C6] Session for a free round: the battle setup with the active loadout (null when the data is not loaded yet: default mech) */
  #freeSession() {
    const d = hangarDataNow();
    if (!d) return null;
    const progress = getProgress();
    const setup = getArenaSetup();
    const session = { ...buildSession(d.catalog, { loadout: activeUsable(progress, d.catalog) ? progress.active : null, setup, cosmetics: d.cosmetics }), missionId: null };
    if (session.arenaMode === DEFENSE_MODE) {   // [C26] Defense: bot allies 0..3 + the monsters' difficulty
      session.arenaOptions = { ...session.arenaOptions, allies: defenseAllies(setup), difficulty: setup.difficulty };
    }
    if (session.arenaMode === TDM_MODE) Object.assign(session, withTdmChoices(session, d.catalog, progress, setup, d.cosmetics));   // [C67]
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

  /**
   * [C18] Starts a round (synchronously: main.js needs the user gesture): first tells the view who wears what - a local session
   * carries arenaOptions.cosmetics (buildSession), a network one the loadouts of its start payload (netCosmetics) - then onPlay.
   */
  #play(session) {
    if (session?.net) setMatchCosmetics(netCosmetics(session.net.start, hangarDataNow()?.cosmetics ?? null));
    else setMatchCosmetics(session?.arenaOptions?.cosmetics ?? null);
    this.onPlay?.(session);
  }

  /** [C6] The Start button of a mission: pays the entry cost, builds the session and starts the arena (synchronously inside the click) */
  #startMission(mission) {
    const d = hangarDataNow();
    if (!d || this.busy) return;
    const progress = getProgress();
    if (!activeUsable(progress, d.catalog)) return;
    const paid = updateProgress((p) => beginMission(p, mission));
    if (!paid.ok) { this.hangarScreens?.missions.open(); return; }
    this.pending = mission;
    const session = { ...buildSession(d.catalog, { mission, loadout: getProgress().active, cosmetics: d.cosmetics }), missionId: mission.id };
    this.#play(session);   // [C18] cosmetics of the enemies to the view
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
    const defense = s.mode === DEFENSE_MODE;   // [C26] bot allies + difficulty (of the monsters)
    const tdm = s.mode === TDM_MODE;           // [C67] team size (= the allies setting + the player) + difficulty
    const range = (r) => Array.from({ length: r.max - r.min + 1 }, (_, i) => r.min + i);
    const allies = defenseAllies(s);
    // [C29a] bots: the menu range, capped by the chosen map(s) once their data is loaded (random: the smallest of the mode)
    const balance = hangarDataNow()?.balance;
    const soloMax = balance && hasArenaChoice(balance, s.mode) ? choiceSoloMax(balance, s.mode, keepArenaChoice(balance, s.mode, s.arena)) : null;
    const enemyRange = { min: A.enemies.min, max: Math.max(A.enemies.min, Math.min(A.enemies.max, soloMax ?? A.enemies.max)) };
    const enemies = Math.min(s.enemies, enemyRange.max);
    return `
      <h2>${t('menu.battle')}</h2>
      ${this.#loadoutLine()}
      <div class="row-label">${t('menu.mode')}</div>
      <div class="factions battle-choices">${A.modes.map((m) => choice('mode', m, m === s.mode, t(`menu.mode.${m}`))).join('')}</div>
      ${this.#mapRowHtml(s, choice)}
      <div ${duel || defense || tdm ? '' : 'hidden'}>
        <div ${duel ? '' : 'hidden'}>
          <div class="row-label">${t('menu.enemies')}</div>
          <div class="factions battle-choices">${range(enemyRange).map((n) => choice('enemies', n, n === enemies, n)).join('')}</div>
        </div>
        <div ${defense || tdm ? '' : 'hidden'}>
          <div class="row-label">${t(tdm ? 'tdm.menu.teamSize' : 'menu.allies')}</div>
          <div class="factions battle-choices">${range(A.allies).map((n) => choice('allies', n, n === allies, tdm ? n + 1 : n)).join('')}</div>
        </div>
        <div class="row-label">${t('menu.difficulty')}</div>
        <div class="factions battle-choices">${A.difficulties.map((d) => choice('difficulty', d, d === s.difficulty, t(`menu.difficulty.${d}`))).join('')}</div>
      </div>
      <div class="menu-actions">
        <button class="menu-btn" data-action="home">${t('common.back')}</button>
        <button class="menu-btn primary" data-action="start" ${this.busy ? 'disabled' : ''}>${t(this.busy ? 'menu.loading' : 'menu.start')}</button>
      </div>`;
  }

  #renderBattle() {
    const el = this.el.querySelector('[data-screen="battle"]');
    if (el) el.innerHTML = this.#battleHtml();
  }

  /** [C6] Creates the hangar screens on the first render, binds them to the new section elements on every later one */
  #attachHangar() {
    const section = (name) => this.el.querySelector(`[data-screen="${name}"]`);
    if (this.hangarScreens) {
      for (const name of [...HANGAR_SCREENS, ...PILOT_SCREENS, ...COSMETICS_SCREENS, ...ACHIEVEMENT_SCREENS]) this.hangarScreens[name].attach(section(name));   // [C14] pilot screens too, [C18] the shop, [C33] achievements
      return;
    }
    const navigate = (screen) => this.show(screen);
    this.hangarScreens = {
      hangar: new HangarScreen(section('hangar'), { navigate }),
      missions: new HangarMissions(section('missions'), { navigate, onStartMission: (mission) => this.#startMission(mission) }),
      workshop: new WorkshopScreen(section('workshop'), { navigate }),
      // [C7] network game: its close() outside a match leaves the room, so it lives in the same open / close group
      // [C45] closeXpSummary: the last round's summary left open in the lobby must not stay over the next match
      net: new NetScreen(section('net'), { navigate, onStart: (net) => { closeXpSummary(); this.pending = null; this.netPending = true; this.#play({ net }); } }),   // [C18] #play: cosmetics of the payload to the view
      // [C14] pilots: the same open / close group (one screen open at a time)
      pilots: new PilotsScreen(section('pilots'), { navigate, onCreate: (slot) => this.#openCreate(slot) }),
      pilotCreate: new PilotCreateScreen(section('pilotCreate'), { navigate }),
      pilotSkills: new PilotSkillsScreen(section('pilotSkills'), { navigate }),   // [C16] pilot skills
      cosmetics: new CosmeticsScreen(section('cosmetics'), { navigate }),   // [C18] the cosmetics shop
      achievements: new AchievementsScreen(section('achievements'), { navigate }),   // [C33]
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
          <button class="menu-btn p9 cmp" data-action="net">${t('net.menu.title')}</button>
          <button class="menu-btn p9 cmp" data-action="achievements">${t('menu.achievements')}</button>
          <button class="menu-btn p9 cmp" data-action="settings">${t('menu.settings')}</button>
          <button class="menu-btn p9 cmp" data-action="credits">${t('menu.credits')}</button>
          <button class="menu-btn p9 cmp" data-action="rts">${t('menu.backToRts')}</button>
          <small class="menu-warn menu-error" data-role="error" role="alert" hidden></small>
          <small class="menu-version">${t('menu.version', { v: CREW_VERSION })}</small>
        </nav>

        <section class="menu-card battle" data-screen="battle"></section>

        <section class="menu-card hangar" data-screen="hangar"></section>
        <section class="menu-card hangar" data-screen="missions"></section>
        <section class="menu-card hangar" data-screen="workshop"></section>
        <section class="menu-card net" data-screen="net"></section>
        <section class="menu-card pilots" data-screen="pilots"></section>
        <section class="menu-card pilots" data-screen="pilotCreate"></section>
        <section class="menu-card hangar pilots" data-screen="pilotSkills"></section>
        <section class="menu-card hangar cosmetics" data-screen="cosmetics"></section>
        <section class="menu-card ach" data-screen="achievements"></section>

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
    this.#syncError();
    this.show(this.screen);
  }

  #onClick(e) {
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
    else if (action === 'hangar') this.show('hangar');
    else if (action === 'pilots') this.show('pilots');   // [C14]
    else if (action === 'cosmetics') this.show('cosmetics');   // [C18]
    else if (action === 'net') this.show('net');   // [C7]
    else if (action === 'achievements') this.show('achievements');   // [C33]
    else if (action === 'play') this.show('battle');
    else if (action === 'start') { this.pending = null; this.#play(this.#freeSession()); }   // synchronously inside the click: main.js needs the user gesture (audio, fullscreen, gyro)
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
    else if (this.screen !== MENU.backScreen) { e.preventDefault(); this.show(HANGAR_BACK[this.screen] ?? PILOT_BACK[this.screen] ?? COSMETICS_BACK[this.screen] ?? MENU.backScreen); }   // [C6] workshop / missions -> hangar, [C14] pilot screens
  }

  dispose() {
    this.disposed = true;
    this.el.removeEventListener('click', this.onElClick);
    window.removeEventListener('keydown', this.onKeyDown);
    if (typeof this.offLanguage === 'function') this.offLanguage();
    this.offPilots?.();   // [C14]
    this.offProgress?.();   // [C33]
    this.toast?.dispose();
    this.toast = null;
    this.settingsScreen?.dispose();
    this.settingsScreen = null;
    if (this.hangarScreens) for (const s of Object.values(this.hangarScreens)) s.dispose();   // [C6]
    this.hangarScreens = null;
    this.el.innerHTML = '';
  }
}
