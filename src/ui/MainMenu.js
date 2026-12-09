// Steel Men – start menu: title screen, new game setup (faction + team colour per team, fog of war, rules)
// and the Settings screen (SettingsScreen.js). The last new-game choice is kept in the player profile
// (src/core/Profile.js) and handed to the game through onStart(settings). All texts go through i18n.
import { MENU, ECONOMY, AIMENU, GAME_SPEED, PLAYERS_UI, AI_PLAYERS, GAME_VERSION, GAME_NAME, A4_UI } from '../config.js';
import { pickAiNames } from '../ai/AiProfiles.js'; // [N6] call signs of computer players
import { doctrineSelectHtml, syncDoctrineSelect, choiceOrDefault } from './DoctrineSelect.js'; // [AID1]
import { avatarHtml, humanAvatarHtml } from './Avatar.js';
import { validPrebuild } from '../game/PreBuild.js'; // [N8] pre-build phase option
import { validStartSet } from '../game/StartSets.js'; // [N15] start set (units a team starts with)
import { getStats } from '../data/Stats.js';
import { oreMultiplierFromSettings } from '../game/OreMultiplier.js'; // [B1]
import { startMultiplierFromSettings } from '../game/StartMultiplier.js'; // [D4]
import { startResearchFromSettings } from '../game/StartResearch.js';
import { optionsHtml, mapSelectHtml, readOptionChange, syncOptions, friendlyFireHtml } from './GameOptions.js'; // [B1]
import { validPopulationCap } from '../game/Economy.js'; // [W5a]
import {
  allianceLetter, ffaAlliances, presetAlliances, alliancePresets, matchingPresetId, normalizeAlliances, aiPerfWarning, hasEnoughAlliances, isAllianceId,
} from '../core/AllianceSetup.js';
import { validCondition, validConditionForSet } from '../game/Victory.js';
import { colorsTooSimilar, firstDistinctColor } from '../core/ColorCheck.js';
import { getNewGame, getSettings, saveNewGame, getAvatarImage, getFavoriteColor } from '../core/Profile.js';
import { colorPickerHtml, syncColorPicker } from './ColorPicker.js'; // [C1-3]
import { onLanguageChange, t } from '../i18n/i18n.js';
import { SettingsScreen } from './SettingsScreen.js';
import { LobbyScreen } from './LobbyScreen.js';
import { LabsScreen } from './LabsScreen.js'; // [LABS1] experimental projects next to the game
import { CampaignMenu } from './campaign/CampaignMenu.js'; // [K2a] "Campaign" screen (mission map, briefing)
import { loadMapCatalog, validMapId, maxMapPlayers } from '../game/MapCatalog.js'; // [MAPS]
import { cleanPicks } from '../game/MapStarts.js';
import { MapPreview, applyStartPick } from './MapPreview.js';

/** Translated faction description when its descriptionKey exists in the language files, else the raw data text */
function raceDescription(race) {
  const text = race.descriptionKey ? t(race.descriptionKey) : '';
  return text && text !== race.descriptionKey ? text : race.description;
}

const TEAM_PALETTE = MENU.teamPalette;
const FRIENDLY_FIRE_DEFAULTS = MENU.friendlyFire;

/** Saved new-game settings or null (kept for older callers; the data now lives in the profile) */
export const loadSettings = () => getNewGame();

/** Merges a change into the saved new-game settings (e.g. a colour changed later in the game) */
export const saveSettings = (patch) => saveNewGame(patch);

const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export class MainMenu {
  /**
   * @param {HTMLElement} el
   * @param {object} opts
   * @param {{key: string, name: string, description?: string, modifiers?: object}[]} opts.races  factions (Stats.raceList)
   * @param {{name: string, color: string}[]} opts.teams                  default team colours (config TEAMS)
   * @param {(settings: {playerCount: number, alliances: number[], races: string[], colors: string[], seats: string[],
   *          aiDifficulty: (string|null)[], aiDoctrine: (string|null)[], friendlyFire: object, fogOfWar: string}) => void} opts.onStart
   *        [N5b] playerCount = 2..teams.length; races / colors / seats / aiDifficulty / alliances have length playerCount,
   *        index = team (seat); seats = 'human' (seat 0) | 'ai'; alliances[team] = alliance id (equal = allies)
   * @param {{createTransport: Function, Lobby: Function}} [opts.multiplayer]  src/net/ API; without it the
   *        Multiplayer button is disabled
   * @param {(startInfo: {settings: object, seats: object[], seed: number, localTeam: number, startAtMs: number},
   *          net: {transport: object, lobby: object}) => void} [opts.onMultiplayerStart]  lobby started a game
   * @param {(settingsCampaign: {campaignId: string, missionId: string, mission: object, difficulty: string, coop: boolean}) => (Promise|void)} [opts.startMission]
   *        [K2a] campaign mission start from the briefing (main.js builds the match; like onStart it may return a promise, the loading
   *        screen covers the wait); without it the briefing's Start button is disabled
   */
  constructor(el, { races, teams, onStart, multiplayer = null, onMultiplayerStart = null, loading = null, saveLoad = null, startMission = null, coop = null }) {
    this.el = el;
    this.startMission = startMission;
    this.coop = coop; // [K7] { createTransport, onStart(info, session) } for the co-op campaign; null = no "Play with two" button
    this.campaignMenu = null; // [K2a] CampaignMenu (created on the first render, re-attached on every re-render)
    this.saveLoad = saveLoad; // [J2] SaveLoadView (src/ui/SaveLoadView.js): "Load game" opens its list; null = item disabled
    this.loading = loading; // [W6] LoadingScreen (src/ui/LoadingScreen.js): shown from Start until onStart / onMultiplayerStart settle
    this.races = races;
    this.teams = teams;
    this.maxPlayers = teams.length; // [N5b] seats of the new-game menu (TEAMS.length)
    this.onStart = onStart;
    this.multiplayer = multiplayer;
    this.onMultiplayerStart = onMultiplayerStart;
    this.mpUnavailable = false; // set when the transport could not be created
    this.lobbyScreen = null;
    this.screen = 'home';
    this.maps = [];           // [MAPS] GameMaps of MAPS.list (loaded below)
    this.preview = null;      // MapPreview of the setup screen
    this.pickSeat = 0;        // seat the next click on a start assigns
    this.settings = this.#initialSettings();
    this.#rerollNames(); // [N6]
    loadMapCatalog().then((maps) => {
      this.maps = maps;
      this.#clampToMap();
      this.#refreshAll();
    });
    this.el.addEventListener('click', (e) => this.#onClick(e));
    this.el.addEventListener('keydown', (e) => { if (e.code === 'Escape' && (this.screen === 'credits' || this.screen === 'labs') && !this.el.hidden) { e.preventDefault(); this.show('home'); } });
    this.el.addEventListener('input', (e) => {
      const team = e.target.dataset.customColor;
      if (team !== undefined) this.#setColor(Number(team), e.target.value);
    });
    this.el.addEventListener('change', (e) => {
      const d = e.target.dataset;
      const opt = readOptionChange(e.target); // [B1] game-setting comboboxes
      if (opt) {
        if (opt.key === 'map') this.#setMap(opt.value);
        else {
          this.settings[opt.key] = opt.value;
          if (opt.key === 'startSet') { // a condition the new set cannot play is switched, and the select redrawn (disabled entry)
            this.settings.victory = validConditionForSet(this.settings.victory, opt.value, getStats());
            this.optionsMaps = null;
          }
          this.#refreshRules();
        }
        return;
      }
      if (d.raceSelect !== undefined) { this.settings.races[Number(d.raceSelect)] = e.target.value; this.#refreshTeam(Number(d.raceSelect)); return; }
      if (d.allianceSelect !== undefined) {
        this.settings.alliances[Number(d.allianceSelect)] = Number(e.target.value);
        this.#alliancesMessage('');
        this.#refreshAll();
        return;
      }
      if (d.aiDiffSelect !== undefined) { this.settings.aiDifficulty[Number(d.aiDiffSelect)] = e.target.value; return; }
      if (d.aiDoctrineSelect !== undefined) { // [AID1] doctrine choice of the seat (random stays secret)
        const team = Number(d.aiDoctrineSelect);
        this.settings.aiDoctrine[team] = choiceOrDefault(e.target.value);
        syncDoctrineSelect(e.target, this.settings.aiDoctrine[team], this.settings.races[team]);
        return;
      }
      const rule = e.target.dataset.rule;
      if (rule === undefined) return;
      this.settings.friendlyFire[rule] = e.target.checked;
      this.#refreshRules();
    });
    this.#render();
    this.show('home');
    onLanguageChange(() => { this.#render(); this.show(this.screen); });
  }

  // Saved choice, validated against the current factions and colour rules
  #initialSettings() {
    const saved = getNewGame() ?? {};
    const keys = this.races.map((r) => r.key);
    const colors = this.teams.map((tm, i) => (isColor(saved.colors?.[i]) ? saved.colors[i].toLowerCase() : tm.color));
    // Saved colours must also obey the similarity rule (the threshold may have changed): fix the later teams
    this.#dedupeColors(colors, colors.length);
    const max = this.maxPlayers;
    const savedCount = Number.isInteger(saved.playerCount) ? saved.playerCount : PLAYERS_UI.defaultPlayerCount;
    return {
      // [N5b] number of players (seats in play); the arrays below always have one entry per possible seat
      playerCount: Math.min(max, Math.max(PLAYERS_UI.minPlayers, savedCount)),
      // [N5b] alliance id of each seat (equal ids = allies); default everybody alone
      alliances: this.teams.map((_, i) => (isAllianceId(saved.alliances?.[i], max) ? saved.alliances[i] : i)),
      races: this.teams.map((_, i) => (keys.includes(saved.races?.[i]) ? saved.races[i] : keys[i % keys.length])),
      colors,
      // Seat of each team in a solo game: seat 0 is the human, every other seat a computer player
      seats: this.teams.map((_, i) => (i === 0 ? 'human' : 'ai')),
      // Difficulty of every team (used only where the seat is 'ai'; remembered in the profile)
      aiDifficulty: this.teams.map((_, i) => (AIMENU.difficulties.includes(saved.aiDifficulty?.[i]) ? saved.aiDifficulty[i] : AIMENU.defaultDifficulty)),
      // [AID1] doctrine choice of every team (doctrine id or random; used only where the seat is 'ai'; the default is random)
      aiDoctrine: this.teams.map((_, i) => choiceOrDefault(saved.aiDoctrine?.[i])),
      friendlyFire: Object.fromEntries(Object.entries(FRIENDLY_FIRE_DEFAULTS).map(([k, def]) =>
        [k, typeof saved.friendlyFire?.[k] === 'boolean' ? saved.friendlyFire[k] : def])),
      fogOfWar: MENU.fogModes.includes(saved.fogOfWar) ? saved.fogOfWar : MENU.defaultFogMode,
      superweapons: saved.superweapons !== false, // [A9-F4a] superweapon buildings and programs allowed (missing = on)
      victory: validConditionForSet(saved.victory, saved.startSet, getStats()), // VICTORY.conditions id the start set can play
      speed: GAME_SPEED.options.includes(saved.speed) ? saved.speed : GAME_SPEED.default, // [N4] game speed multiplier
      prebuild: validPrebuild(saved.prebuild), // [N8] pre-build phase in minutes (PREBUILD.options, 0 = off)
      startSet: validStartSet(saved.startSet, getStats()), // [N15] stats.json rules.economy.startSetOrder id (default set when unknown)
      // Economy: energy storage cap and deposits that never run out (Economy.js)
      energyCap: ECONOMY.energyCaps.includes(saved.energyCap) ? saved.energyCap : ECONOMY.defaultEnergyCap,
      populationCap: validPopulationCap(saved.populationCap), // [W5a] 100..500 | 'infinite'
      oreMultiplier: oreMultiplierFromSettings(saved), // [B1] 0.5 | 1 | 2 | 4 | 'infinite' (old infiniteDeposits → 'infinite')
      startMultiplier: startMultiplierFromSettings(saved), // [D4] 0.5 | 1 | 2 | 4 | 'infinite' (starting resources)
      startResearch: startResearchFromSettings(saved), // 0 = none | 1 | 2 | 3 (starting research tier)
      // [MAPS] map id (MAPS.list) and picked starts { seat: start index } (validated when the map is known)
      map: validMapId(saved.map),
      startPicks: saved.startPicks && typeof saved.startPicks === 'object' ? { ...saved.startPicks } : {},
    };
  }

  // ---------- [MAPS] map choice, preview, start picks ----------

  #currentMap() { return this.maps.find((m) => m.id === this.settings.map) ?? null; }

  // Seats the chosen map has room for (unknown map: all seats)
  #mapPlayers() { return Math.max(PLAYERS_UI.minPlayers, this.#currentMap()?.players ?? this.maxPlayers); }

  // Player count and picks must fit the map
  #clampToMap() {
    const s = this.settings;
    s.playerCount = Math.min(s.playerCount, this.#mapPlayers(), this.maxPlayers);
    const map = this.#currentMap();
    s.startPicks = map ? cleanPicks(s.startPicks, s.playerCount, map.players) : {};
    if (this.pickSeat >= s.playerCount) this.pickSeat = 0;
    // [B1] alliances must stay valid for the new seat count: when everybody would be in one alliance, everybody plays alone
    const active = s.alliances.slice(0, s.playerCount);
    if (!hasEnoughAlliances(active)) ffaAlliances(s.playerCount)?.forEach((id, i) => { s.alliances[i] = id; });
  }

  #mapBlock() {
    return `
      <div class="setup-map map-select">
        <div class="map-pick" data-role="map-select"></div>
        <div class="map-select-body">
          <div class="map-preview-box" data-role="map-preview"></div>
          <div class="map-side">
            <p class="menu-muted" data-role="map-desc"></p>
            <div class="row-label">${t('setup.map.startPick')}</div>
            <div class="factions" data-role="pick-seats"></div>
            <button class="faction" data-map-random title="${escapeHtml(t('setup.map.randomStarts.hint'))}"><b>${t('setup.map.randomStarts')}</b></button>
            <small class="menu-muted">${t('setup.map.startHint')}</small>
          </div>
        </div>
      </div>`;
  }

  #mountPreview() {
    this.preview?.dispose();
    this.preview = new MapPreview({ onPick: (start) => this.#pickStart(start), title: t('setup.map.startHint') });
    this.el.querySelector('[data-role="map-preview"]')?.appendChild(this.preview.el);
  }

  #pickStart(start) {
    const { picks, nextSeat } = applyStartPick(this.settings.startPicks, this.pickSeat, start, this.settings.playerCount);
    this.settings.startPicks = picks;
    this.pickSeat = nextSeat;
    this.#refreshMap();
  }

  #setMap(id) {
    if (id === this.settings.map) return;
    this.settings.map = validMapId(id);
    this.settings.startPicks = {};
    this.pickSeat = 0;
    this.#clampToMap();
    this.#refreshAll();
  }

  #refreshMap() {
    const desc = this.el.querySelector('[data-role="map-desc"]');
    if (!desc) return;
    const map = this.#currentMap();
    desc.textContent = map?.description ?? '';
    const count = this.settings.playerCount;
    this.el.querySelector('[data-role="pick-seats"]').innerHTML = Array.from({ length: count }, (_, i) => `
      <button class="faction pick-seat${i === this.pickSeat ? ' on' : ''}" data-pick-seat="${i}" title="${escapeHtml(this.#teamName(i))}">
        <span class="team-dot" style="background:${this.settings.colors[i]}"></span><b>${i + 1}</b></button>`).join('');
    this.preview?.setMap(map);
    this.preview?.setMarks(Object.entries(this.settings.startPicks).filter(([seat]) => Number(seat) < count)
      .map(([seat, start]) => ({ start, color: this.settings.colors[seat], label: String(Number(seat) + 1) })));
  }

  // The colours of the first `count` seats must differ clearly: a later colour too close to an earlier one is replaced
  #dedupeColors(colors, count) {
    for (let i = 1; i < count; i++) {
      if (colors.slice(0, i).some((c) => colorsTooSimilar(c, colors[i]))) {
        colors[i] = firstDistinctColor(TEAM_PALETTE.map((p) => p.color), colors.filter((_, j) => j !== i)) ?? colors[i];
      }
    }
  }

  // [N6] A fresh seed per new-game screen: the computer seats (1..max-1) get different call signs, never repeated.
  // The seed is menu state only (not saved); the chosen names travel in onStart (settings.aiNames / avatars).
  #rerollNames() {
    this.aiSeed = Math.floor(Math.random() * AI_PLAYERS.seedRange);
    this.aiIdentities = pickAiNames(this.maxPlayers - 1, this.aiSeed); // seat i (i >= 1) uses [i - 1]
  }

  // Call sign + avatar index of a computer seat, null for seat 0 (the local human)
  #aiIdentity(i) { return i === 0 ? null : (this.aiIdentities[i - 1] ?? null); }

  // Seat 0 is the local human; the others are computer players with a call sign
  #teamName(i) {
    if (i === 0) return getSettings().nickname || t('common.player');
    return this.#aiIdentity(i)?.name ?? t('setup.computer', { n: i });
  }

  // [N5b] Player count and quick alliance layouts
  #playersBlock() {
    const counts = Array.from({ length: this.maxPlayers - PLAYERS_UI.minPlayers + 1 }, (_, k) => PLAYERS_UI.minPlayers + k);
    return `
      <div class="setup-tools players">
        <span class="row-label">${t('setup.playerCount')}</span>
        <div class="factions">${counts.map((n) => `
          <button class="faction" data-player-count="${n}"><b>${n}</b></button>`).join('')}</div>
        <span class="row-label">${t('setup.alliances')}</span>
        <div class="factions">
          <button class="faction" data-alliance-preset="ffa" title="${escapeHtml(t('setup.alliance.ffa.hint'))}"><b>${t('setup.alliance.ffa')}</b></button>
          <span class="factions" data-role="preset-buttons"></span>
        </div>
      </div>
      <p class="menu-warn perf-warn" data-role="perf-warn" role="note" hidden></p>`;
  }

  #refreshPlayers() {
    const count = this.settings.playerCount;
    // [A4-UI] a count is offered when some map has that many starts (choosing it switches to such a map)
    const fit = Math.min(this.maxPlayers, this.maps.length ? maxMapPlayers(this.maps) : this.maxPlayers);
    for (const b of this.el.querySelectorAll('[data-player-count]')) {
      b.classList.toggle('on', Number(b.dataset.playerCount) === count);
      b.disabled = Number(b.dataset.playerCount) > fit;
      b.title = b.disabled ? t('setup.map.tooManyPlayers') : '';
    }
    const active = this.settings.alliances.slice(0, count);
    const ffa = active.every((a, i) => active.indexOf(a) === i);
    const onId = matchingPresetId(count, active);
    const presetBox = this.el.querySelector('[data-role="preset-buttons"]');
    if (presetBox) {
      const key = `${count}|${t('setup.alliances')}`; // redrawn only when the count (or language) changes
      if (presetBox.dataset.key !== key) {
        presetBox.dataset.key = key;
        presetBox.innerHTML = alliancePresets(count).map((p) => `
          <button class="faction" data-alliance-preset="${p.id}" title="${escapeHtml(t(`setup.alliance.${p.id}.hint`))}"><b>${t(`setup.alliance.${p.id}`)}</b></button>`).join('');
      }
      for (const b of presetBox.querySelectorAll('[data-alliance-preset]')) b.classList.toggle('on', b.dataset.alliancePreset === onId);
    }
    this.el.querySelector('[data-alliance-preset="ffa"]')?.classList.toggle('on', ffa);
    this.el.querySelector('[data-role="seats"]')?.classList.toggle('compact', count > A4_UI.compactSeatsAbove);
    const warn = this.el.querySelector('[data-role="perf-warn"]'); // computer players = all seats but the human one
    if (warn) {
      const show = aiPerfWarning(count - 1);
      warn.hidden = !show;
      if (show) warn.textContent = t('perf.aiWarning', { n: count - 1, max: A4_UI.recommendedMaxAi });
    }
  }

  #setPlayerCount(n) {
    this.settings.playerCount = Math.min(this.maxPlayers, Math.max(PLAYERS_UI.minPlayers, n));
    // [A4-UI] the chosen map has too few starts: switch to the first map that has enough
    if (this.maps.length && (this.#currentMap()?.players ?? 0) < this.settings.playerCount) {
      const fitMap = this.maps.find((m) => m.players >= this.settings.playerCount);
      if (fitMap) { this.settings.map = fitMap.id; this.settings.startPicks = {}; this.pickSeat = 0; }
    }
    this.#clampToMap(); // [MAPS]
    this.#dedupeColors(this.settings.colors, this.settings.playerCount);
    this.#alliancesMessage('');
    this.#message('');
    this.#refreshAll();
  }

  #applyAlliancePreset(kind) {
    const count = this.settings.playerCount;
    const layout = kind === 'ffa' ? ffaAlliances(count) : presetAlliances(count, kind);
    if (!layout) return;
    layout.forEach((id, i) => { this.settings.alliances[i] = id; });
    this.#alliancesMessage('');
    this.#refreshAll();
  }

  #alliancesMessage(text) {
    const p = this.el.querySelector('[data-role="alliance-message"]');
    if (!p) return;
    p.textContent = text;
    p.hidden = !text;
  }

  // Game rules block: fog of war + friendly fire master switch + options that only apply while it is on
  #rulesBlock() {
    // [B1] comboboxes (GameOptions.js, drawn again when the map list arrives) + friendly-fire checkboxes
    return `
      <aside class="setup-side">
        <h3>${t('setup.rules')}</h3>
        <div class="setup-options" data-role="options"></div>
        <div class="setup-ff" data-role="ff">${friendlyFireHtml(this.settings.friendlyFire, { attr: 'data-rule' })}</div>
      </aside>`;
  }

  // Syncs the rule controls with the settings; options are disabled while friendly fire is off
  #refreshRules() {
    const ff = this.settings.friendlyFire;
    for (const input of this.el.querySelectorAll('[data-rule]')) {
      input.checked = ff[input.dataset.rule];
      if (input.dataset.rule !== 'enabled') {
        input.disabled = !ff.enabled;
        input.closest('.rule').classList.toggle('disabled', !ff.enabled);
      }
    }
    const box = this.el.querySelector('[data-role="options"]');
    const mapBox = this.el.querySelector('[data-role="map-select"]'); // [W5a] map select above the preview
    if (box) {
      // [A4-UI] the map list also depends on the player count (only maps with enough starts are offered)
      const mapKey = `${this.settings.playerCount}|${this.settings.map}`;
      if (this.optionsMaps !== this.maps) { // first draw, or the map catalogue arrived
        this.optionsMaps = this.maps;
        this.optionsMapKey = mapKey;
        box.innerHTML = optionsHtml(this.settings);
        if (mapBox) mapBox.innerHTML = mapSelectHtml(this.settings, { maps: this.maps, minPlayers: this.settings.playerCount });
      } else if (mapBox && this.optionsMapKey !== mapKey) {
        this.optionsMapKey = mapKey;
        mapBox.innerHTML = mapSelectHtml(this.settings, { maps: this.maps, minPlayers: this.settings.playerCount });
      }
      syncOptions(box, this.settings);
      if (mapBox) syncOptions(mapBox, this.settings);
    }
  }

  /** Switches the visible screen: 'home' | 'setup' | 'settings' | 'lobby' | 'campaign' | 'credits' | 'labs'; false hides the whole menu */
  show(screen) {
    const prev = this.screen;
    const wasHidden = this.el.hidden;
    if (screen) this.screen = screen;
    this.el.hidden = !screen;
    if (screen) this.el.dataset.screen = screen; // frame width per screen (menu.css)
    for (const s of this.el.querySelectorAll('[data-screen]')) s.hidden = s.dataset.screen !== screen;
    if (prev === 'lobby' && screen !== 'lobby') this.lobbyScreen?.close(); // leaving the lobby drops the connection
    if (screen === 'setup') this.#refreshAll(); // nickname may have changed in Settings
    if (screen === 'settings') this.settingsScreen?.open();
    if (screen === 'home') this.#refreshMultiplayerButton();
    if (screen === 'credits') this.el.querySelector('[data-screen="credits"] [data-action="home"]')?.focus(); // Esc (keydown below) needs focus inside the menu
    if (screen === 'labs') { // [LABS1] same rules as credits (Esc needs focus inside the menu); the list is reloaded only on a fresh open
      this.el.querySelector('[data-screen="labs"] [data-labs-back]')?.focus();
      if (prev !== 'labs' || wasHidden) this.labsScreen?.open();
    } else this.labsScreen?.close();
    if (screen === 'lobby' && (prev !== 'lobby' || wasHidden)) this.#openLobby(); // not on a re-render (language change)
    if (screen === 'campaign' && (prev !== 'campaign' || wasHidden)) this.campaignMenu?.open(); // [K2a] same rule: not on a re-render
    else if (screen !== 'campaign') this.campaignMenu?.close(); // [K2a] also for show(false): the Esc listener goes away
  }

  async #openLobby() {
    if (!this.lobbyScreen) { this.show('home'); return; }
    const ok = await this.lobbyScreen.open();
    if (!ok && this.screen === 'lobby') this.show('home'); // onUnavailable already flagged it
  }

  #refreshMultiplayerButton() {
    const btn = this.el.querySelector('[data-action="multiplayer"]');
    const note = this.el.querySelector('[data-role="mp-note"]');
    if (!btn || !note) return;
    const reason = !this.multiplayer ? t('menu.multiplayer.unavailable')
      : this.mpUnavailable ? t('menu.multiplayer.noConnection') : '';
    btn.disabled = !this.multiplayer;
    btn.title = reason;
    note.textContent = reason;
    note.hidden = !reason;
  }

  #render() {
    this.optionsMaps = null; // [B1] the comboboxes are drawn again with the new markup
    this.el.innerHTML = `
      <div class="menu-bg"></div>
      <div class="menu-content">
        <div class="menu-frame p9 sym">
        <header class="menu-title">
          <h1>${GAME_NAME}</h1>
          <p>${t('menu.title.tagline')}</p>
        </header>

        <nav class="menu-home" data-screen="home">
          <button class="menu-btn p9 cmp primary" data-action="campaign">${t('campaignUi.title')}</button>
          <button class="menu-btn p9 cmp" data-action="new">${t('menu.newGame')}</button>
          <button class="menu-btn p9 cmp" data-action="multiplayer">${t('menu.multiplayer')}</button>
          <small class="menu-warn" data-role="mp-note" hidden></small>
          <button class="menu-btn p9 cmp" data-action="load"${this.saveLoad ? '' : ' disabled'}>${t('menu.loadGame')}</button>
          <button class="menu-btn p9 cmp" data-action="labs">${t('menu.labs')}</button>
          <button class="menu-btn p9 cmp" data-action="settings">${t('menu.settings')}</button>
          <button class="menu-btn p9 cmp" data-action="credits">${t('menu.credits')}</button>
          <small class="menu-version">${t('menu.version', { v: GAME_VERSION })}</small>
        </nav>

        <section class="menu-card settings" data-screen="settings"></section>

        <section class="menu-card credits" data-screen="credits">
          <h2>${t('credits.title')}</h2>
          <p class="credits-line">${t('credits.idea')}</p>
          <p class="credits-line">${t('credits.creator')}</p>
          <div class="menu-actions">
            <button class="menu-btn" data-action="home">${t('common.back')}</button>
          </div>
        </section>

        <section class="menu-card labs" data-screen="labs"></section>

        <section class="menu-card lobby" data-screen="lobby"></section>

        <section class="menu-card campaign" data-screen="campaign"></section>

        <section class="menu-card setup" data-screen="setup">
          <h2>${t('menu.newGame')}</h2>
          <div class="setup-layout">
            <div class="setup-main">
              ${this.#playersBlock()}
              <div class="setup-seats" data-role="seats">
                <div class="setup-seat head"><span>${t('setup.player')}</span><span>${t('setup.faction')}</span><span>${t('setup.teamColor')}</span><span>${t('setup.alliance.short')}</span><span>${t('ai.difficulty')} / ${t('ai.doctrine')}</span></div>
                ${this.teams.map((tm, i) => this.#teamBlock(i)).join('')}
              </div>
              <p class="menu-warn" data-role="color-message" hidden></p>
              <p class="menu-warn" data-role="alliance-message" hidden></p>
              ${this.#mapBlock()}
            </div>
            ${this.#rulesBlock()}
          </div>
          <div class="menu-actions">
            <button class="menu-btn" data-action="home">${t('common.back')}</button>
            <button class="menu-btn primary" data-action="start">${t('menu.start')}</button>
          </div>
        </section>
        </div>
      </div>`;
    const settingsEl = this.el.querySelector('[data-screen="settings"]');
    if (this.settingsScreen) this.settingsScreen.attach(settingsEl);
    else this.settingsScreen = new SettingsScreen(settingsEl, { onBack: () => this.#settingsBack() });
    this.#mountPreview(); // [MAPS]
    this.#renderLabs();
    this.#renderLobby();
    this.#renderCampaign();
    this.#refreshAll();
  }

  /**
   * [K2a] Opens the campaign screen on a campaign and mission (e.g. main.js after "To menu" at the end of a mission).
   * missionId omitted / not open = the campaign's current mission (after a win the next open one). Unknown or locked campaign =
   * the first available one. Also works while the menu is hidden.
   */
  openCampaign(campaignId, missionId = null) {
    const visible = this.screen === 'campaign' && !this.el.hidden; // show() does not call open() again for a visible campaign screen
    this.campaignMenu?.preselect(campaignId, missionId);
    this.show('campaign');
    if (visible) this.campaignMenu?.open();
  }

  // [K2a] The campaign section is rebuilt with the menu; the CampaignMenu object (selection, loaded data) stays
  #renderCampaign() {
    const el = this.el.querySelector('[data-screen="campaign"]');
    this.campaignMenu ??= new CampaignMenu({
      onBack: () => this.show('home'),
      onStart: (settingsCampaign) => this.#launch(() => this.startMission(settingsCampaign)),
      canStart: Boolean(this.startMission),
      // [K7] the co-op start goes through the loading screen like every other start; the session stays alive for the game
      coop: this.coop ? { ...this.coop, onStart: (info, session) => this.#launch(() => this.coop.onStart?.(info, session)) } : null,
      saveLoad: this.saveLoad,
    });
    this.campaignMenu.attach(el);
  }

  // [LABS1] The labs section is rebuilt with the menu; the LabsScreen object (loaded list) stays
  #renderLabs() {
    this.labsScreen ??= new LabsScreen({ onBack: () => this.show('home') });
    this.labsScreen.attach(this.el.querySelector('[data-screen="labs"]'));
  }

  // The lobby section is rebuilt with the menu (language change); the LobbyScreen object and its connection stay
  #renderLobby() {
    if (!this.multiplayer) return;
    const lobbyEl = this.el.querySelector('[data-screen="lobby"]');
    if (this.lobbyScreen) { this.lobbyScreen.attach(lobbyEl); return; }
    this.lobbyScreen = new LobbyScreen({
      multiplayer: this.multiplayer,
      races: this.races,
      teams: this.teams,
      saveLoad: this.saveLoad, // [A2-ui] "Load game" in the multiplayer menu (host picks a saved MP game)
      onStart: (info, net) => { this.#launch(() => this.onMultiplayerStart?.(info, net)); },
      onBack: () => this.show('home'),
      onUnavailable: () => { this.mpUnavailable = true; this.#refreshMultiplayerButton(); if (this.screen === 'lobby') this.show('home'); },
    });
    this.lobbyScreen.attach(lobbyEl);
  }

  /** Settings opened from the in-game menu: shows the Settings screen, calls returnTo when Back is pressed */
  openSettingsFrom(returnTo) {
    this.settingsReturn = returnTo;
    this.show('settings');
  }

  #settingsBack() {
    const returnTo = this.settingsReturn;
    this.settingsReturn = null;
    if (returnTo) { this.show(false); returnTo(); } else this.show('home');
  }

  #refreshAll() {
    this.#refreshPlayers();
    for (let i = 0; i < this.teams.length; i++) this.#refreshTeam(i);
    this.#refreshRules();
    this.#refreshMap(); // [MAPS] seat colours / count shown in the start picker
  }

  #teamBlock(i) {
    const factions = this.races.map((r) => `
      <option value="${escapeHtml(r.key)}" title="${escapeHtml(raceDescription(r) || r.name)}">${escapeHtml(r.name)}</option>`).join('');
    const picker = colorPickerHtml({ color: this.settings.colors[i], buttonAttrs: `data-team="${i}"`, inputAttrs: `data-custom-color="${i}"` }); // [C1-3] shared picker
    return `
      <div class="setup-seat" data-team-block="${i}">
        <div class="seat-player"><span class="team-dot" data-role="dot"></span><span data-role="avatar"></span><b data-role="team-name"></b></div>
        <div class="seat-cell col">
          <select class="seat-select" data-race-select="${i}" aria-label="${escapeHtml(t('setup.faction'))}">${factions}</select>
          <small class="menu-muted" data-role="mods"></small>
        </div>
        ${picker}
        <select class="seat-select" data-alliance-select="${i}" title="${escapeHtml(t('setup.alliance.hint'))}" aria-label="${escapeHtml(t('setup.alliance'))}">${Array.from({ length: this.maxPlayers }, (_, id) => `
          <option value="${id}">${escapeHtml(allianceLetter(id))}</option>`).join('')}</select>
        <div class="seat-cell col" data-role="ai-block" hidden>
          <select class="seat-select" data-ai-diff-select="${i}" aria-label="${escapeHtml(t('ai.difficulty'))}">${AIMENU.difficulties.map((id) => `
            <option value="${id}" title="${escapeHtml(t(`ai.difficulty.${id}.hint`))}">${t(`ai.difficulty.${id}`)}</option>`).join('')}</select>
          ${doctrineSelectHtml(`data-ai-doctrine-select="${i}"`, this.settings.aiDoctrine[i], this.settings.races[i])}
        </div>
      </div>`;
  }

  /**
   * Faction card line of the race modifiers: "label ±n %" per value ≠ 1. [FP1] Object values: per damage type
   * (damageTaken: key mod.damageTaken.<type>) or per production category (cost / buildTime: "label (category)",
   * key mod.category.<category>; the default entry has no suffix). A missing i18n key shows the data key.
   */
  #modifierText(mods = {}) {
    const label = (key, fallback) => { const s = t(key); return s === key ? fallback : s; };
    const pct = (v) => `${v > 1 ? '+' : '−'}${Math.round(Math.abs(v - 1) * 100)} %`;
    const parts = [];
    for (const [k, v] of Object.entries(mods)) {
      if (typeof v === 'number') {
        if (v !== 1) parts.push(`${label(`mod.${k}`, k)} ${pct(v)}`);
      } else if (v && typeof v === 'object') {
        for (const [sub, f] of Object.entries(v)) {
          if (typeof f !== 'number' || f === 1) continue;
          if (k === 'damageTaken') parts.push(`${label(`mod.damageTaken.${sub}`, `${k} ${sub}`)} ${pct(f)}`);
          else if (sub === 'default') parts.push(`${label(`mod.${k}`, k)} ${pct(f)}`);
          else parts.push(`${label(`mod.${k}`, k)} (${label(`mod.category.${sub}`, sub)}) ${pct(f)}`);
        }
      }
    }
    return parts.join(' · ') || t('setup.noModifiers');
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const { action, team } = btn.dataset;
    const color = btn.classList.contains('swatch') ? btn.dataset.value : undefined; // [C1-3] ColorPicker buttons carry data-value
    if (btn.disabled) return;
    if (action === 'new') { this.#rerollNames(); this.show('setup'); this.#offerFavoriteColor(); }
    else if (action === 'load') this.saveLoad?.openList({ inGame: false }); // [J2]
    else if (action === 'multiplayer') this.show('lobby');
    else if (action === 'campaign') this.show('campaign'); // [K2a]
    else if (action === 'settings') this.show('settings');
    else if (action === 'credits') this.show('credits');
    else if (action === 'labs') this.show('labs'); // [LABS1]
    else if (action === 'home') this.show('home');
    else if (action === 'start') this.#start();
    else if (btn.dataset.pickSeat !== undefined) { this.pickSeat = Number(btn.dataset.pickSeat); this.#refreshMap(); }
    else if (btn.dataset.mapRandom !== undefined) { this.settings.startPicks = {}; this.pickSeat = 0; this.#refreshMap(); }
    else if (btn.dataset.playerCount !== undefined) this.#setPlayerCount(Number(btn.dataset.playerCount));
    else if (btn.dataset.alliancePreset !== undefined) this.#applyAlliancePreset(btn.dataset.alliancePreset);
    else if (color !== undefined) this.#setColor(Number(team), color);
  }

  // [C1-3] Opening the new-game screen: seat 0 (the human) offers the favourite colour of the profile. When another seat
  // already has it (or a similar one) the human gets the first free palette colour and a notice says so.
  #offerFavoriteColor() {
    const fav = getFavoriteColor();
    if (!fav) return;
    const others = this.#otherColors(0);
    const clash = others.some((c) => colorsTooSimilar(c, fav));
    this.settings.colors[0] = clash ? (firstDistinctColor(TEAM_PALETTE.map((p) => p.color), others) ?? this.settings.colors[0]) : fav;
    this.#refreshAll();
    this.#message(clash ? t('setup.favoriteColorTaken') : '');
  }

  // Colours of the other seats that take part (the first playerCount seats)
  #otherColors(team) { return this.settings.colors.slice(0, this.settings.playerCount).filter((_, i) => i !== team); }

  // Colours of two players must differ clearly (COLOR_SIMILARITY.minDeltaE): a too similar pick is refused
  #setColor(team, color) {
    if (this.#otherColors(team).some((c) => colorsTooSimilar(c, color))) {
      this.#message(t('setup.colorRefused'));
    } else {
      this.settings.colors[team] = color.toLowerCase();
      this.#message('');
    }
    this.#refreshAll();
  }

  #message(text) {
    const p = this.el.querySelector('[data-role="color-message"]');
    p.textContent = text;
    p.hidden = !text;
  }

  // Highlights the chosen faction and colour of a team; swatches too close to the other team's colour are disabled
  #refreshTeam(i) {
    const block = this.el.querySelector(`[data-team-block="${i}"]`);
    const { races, colors } = this.settings;
    const others = this.#otherColors(i);
    block.hidden = i >= this.settings.playerCount; // [N5b] seats beyond the player count do not exist
    block.querySelector('[data-alliance-select]').value = String(this.settings.alliances[i]);
    block.querySelector('[data-race-select]').value = races[i];
    const race = this.races.find((r) => r.key === races[i]);
    block.querySelector('[data-role="mods"]').textContent = race ? this.#modifierText(race.modifiers) : '';
    const aiBlock = block.querySelector('[data-role="ai-block"]');
    aiBlock.hidden = this.settings.seats[i] !== 'ai';
    block.querySelector('[data-ai-diff-select]').value = this.settings.aiDifficulty[i];
    syncDoctrineSelect(block.querySelector('[data-ai-doctrine-select]'), this.settings.aiDoctrine[i], races[i]); // [AID1] names follow the faction
    syncColorPicker(block, colors[i], others); // [C1-3]
    block.querySelector('[data-role="dot"]').style.background = colors[i];
    block.querySelector('[data-role="team-name"]').textContent = this.#teamName(i);
    const id = this.settings.seats[i] === 'ai' ? this.#aiIdentity(i) : null; // [N6] avatar in the team colour
    block.querySelector('[data-role="avatar"]').innerHTML = id
      ? avatarHtml({ name: id.name, avatar: id.avatar, color: colors[i], size: AI_PLAYERS.avatar.sizes.menu })
      : (i === 0 ? humanAvatarHtml({ image: getAvatarImage(), color: colors[i], size: AI_PLAYERS.avatar.sizes.menu }) : ''); // [UISMALL]
  }

  #start() {
    const n = this.settings.playerCount;
    const alliances = this.settings.alliances.slice(0, n);
    if (!hasEnoughAlliances(alliances)) { // everybody allied: nobody could win
      this.#alliancesMessage(t('setup.alliance.needTwo'));
      return;
    }
    const settings = {
      playerCount: n,
      alliances: normalizeAlliances(alliances), // [N5b] dense ids in order of first appearance
      races: this.settings.races.slice(0, n),
      colors: this.settings.colors.slice(0, n),
      seats: this.settings.seats.slice(0, n),
      aiDifficulty: this.settings.seats.slice(0, n).map((s, i) => (s === 'ai' ? this.settings.aiDifficulty[i] : null)),
      // [AID1] doctrine choice (doctrine id or random; random is resolved from the seed by main.js) of every computer seat
      aiDoctrine: this.settings.seats.slice(0, n).map((s, i) => (s === 'ai' ? this.settings.aiDoctrine[i] : null)),
      // [N6] call sign / avatar index of every computer seat (null for the human); same indices as seats
      aiNames: this.settings.seats.slice(0, n).map((s, i) => (s === 'ai' ? (this.#aiIdentity(i)?.name ?? null) : null)),
      avatars: this.settings.seats.slice(0, n).map((s, i) => (s === 'ai' ? (this.#aiIdentity(i)?.avatar ?? null) : null)),
      friendlyFire: { ...this.settings.friendlyFire },
      fogOfWar: this.settings.fogOfWar,
      superweapons: this.settings.superweapons !== false, // [A9-F4a]
      victory: this.settings.victory,
      speed: this.settings.speed, // [N4] game speed multiplier (GAME_SPEED.options)
      prebuild: this.settings.prebuild, // [N8] pre-build minutes (PREBUILD.options, 0 = off)
      startSet: this.settings.startSet, // [N15] start set id
      energyCap: this.settings.energyCap,
      populationCap: this.settings.populationCap, // [W5a]
      oreMultiplier: this.settings.oreMultiplier, // [B1] 0.5 | 1 | 2 | 4 | 'infinite'
      startMultiplier: this.settings.startMultiplier, // [D4] 0.5 | 1 | 2 | 4 | 'infinite'
      startResearch: this.settings.startResearch, // 0 = none | 1 | 2 | 3
      // [MAPS] map id and picked starts { seat: start index }; seats without a pick get one from the seed (MapStarts.js)
      map: this.settings.map,
      startPicks: { ...this.settings.startPicks },
    };
    // The profile keeps the whole menu state (all seats and the raw alliance ids), not only the seats in play
    saveNewGame(this.settings); // saveNewGame clones
    this.#launch(() => this.onStart?.(settings));
  }

  /**
   * [W6] Hides the menu and covers the screen with the loading screen until `start()` (a promise from main.js:
   * the match is built, in multiplayer every player is loaded) settles. Without a loading screen: as before.
   */
  #launch(start) {
    const loading = this.loading;
    loading?.show();
    this.show(false);
    (async () => {
      await loading?.painted; // the overlay is drawn before the heavy work starts
      try { await start(); } finally { loading?.hide(); }
    })().catch((err) => console.error(err));
  }
}
