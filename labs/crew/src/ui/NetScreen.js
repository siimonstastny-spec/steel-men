// STEEL MEN: Crew - network game screen (block C7, phase B): host a room or join one with its code, then the lobby -
// slots of team A / B (pilot, bot, ready), the host's team sizes, AI difficulty and Start. Rendered into a menu section
// ([data-screen="net"]), same interface as the hangar screens:
//
//   const screen = new NetScreen(sectionEl, { navigate, onStart: (net) => ... });
//   screen.open(); screen.close(); screen.attach(el); screen.dispose();
//   screen.isOpen, screen.inMatch
//
// onStart(net) gets { lobby, start, balance, arenaData } (mountArena's `net` option). On the host it runs synchronously
// inside the click on Start (the arena wants the user gesture); on a client it runs when the host's start arrives.
// The screen owns the transport and the lobby: they live on through the match (the arena's sessions use the lobby's
// channel) and the screen shows the lobby again when it is opened after the match. Leaving the screen outside a
// match (Back, Esc) leaves the room. Errors: t(err.i18nKey).
//
// Block C7c: the menu view lists public rooms (src/net/LobbyDirectory.js; Join without typing the code, Refresh);
// the code stays as the second way in. The host picks public (announced while the lobby is open, default) or
// private (code only). Every player brings its active workshop loadout (lobby presence); the host validates it at
// start, onStart gets the balance patched with the accepted loadouts (matchSetup.startBalance).
//
// Block C20: the host picks the mode (network modes of balance.modes: teams / free for all), in a free for all the
// player count (slider, range from the mode's minMechs / maxMechs and the arena's ffaSpawns) and whether free slots
// are filled with bots. Free-for-all slots are one list without teams. The public list shows "mode n/max".
// The map: block C29a below.
//
// Block C29a: the host picks the map in the lobby (Random / a map of balance.modes.<mode>.arenas, modes with a choice
// only), clients see it read-only. Lobby limits (team size, free-for-all players) follow the chosen map, Random = the
// smallest over the mode's maps. On every Start the host decides Random to a concrete map (Math.random, outside the
// simulation) and sends it in start.arena; the arena data of a mode's maps is loaded with the mode (ArenaDataCache.js),
// so the host has the chosen one at once inside its click.
//
// Block C26: Defense (co-op, format 'coop'): 1..maxMechs players on one slot list "Obránci (n/max)", bots yes / no,
// the difficulty goes to the monsters. Its balance carries balance.defense (data/defense.json) like single player.
//
// Block C45: after a match the host reopens the lobby as soon as its match ends (the driver is gone), a client shows
// "waiting for the host" until the host's reopened state arrives (lobby.waitingForHost) instead of the match's last
// picture; clients see the difficulty only with bots / in co-op (showsDifficulty); a rebuild of the lobby gives the focus
// back to the control with the same data-net-field (keyboard / gamepad go on; an open select is still never rebuilt).
//
// Block C128: Steelfront - the mode defaults to 4 v 4 (free slots = bots), the host's Start opens the faction vote
// (lobby.startVote, src/ui/SteelfrontVoteDialog.js over the lobby for every seated player: own team's votes only); in the
// result phase the host's Start (dialog) starts the match inside its click (round 3: the user gesture), the lobby's
// 'voteDone' is the fallback (balance withFactions + start.factions). Every peer applies start.factions before startBalance.

import { NET, NET_DIRECTORY, NET_LINK, NET_LOBBY, NET_UI } from '../config.js';
import { t } from '../i18n/i18n.js';
import { createTransport } from '../net/transports/index.js';
import { Lobby, LOBBY_ERROR, normalizeCode } from '../net/Lobby.js';
import { LobbyAnnouncer, LobbyDirectory } from '../net/LobbyDirectory.js';
import { arenaChoiceLimits, dataFingerprint, fillsBots, isCoop, isSlotList, lobbySlotActive, SETUP_ERROR, showsDifficulty,
  slotTeam, startBalance, lobbyBotSlots, defenseOptionsOf } from '../net/matchSetup.js';
import { MATCH_FORMAT, modeLimits, resolveMatch, arenaChoiceIds, choiceArenas, hasArenaChoice, keepArenaChoice, pickArena,
  RANDOM_ARENA } from '../sim/match.js';
import { arenaDataNow, arenaName, loadArenaData, loadArenasData } from './ArenaDataCache.js';   // [C29a]
import { PHASE } from '../sim/ArenaSim.js';            // [C26] player notices end with the round
import { LINK_TEXT } from '../net/LinkWatch.js';
import { getActivePilot, getArenaSetup, getProgress, saveArenaSetup } from '../core/Profile.js';
import { getPaint } from '../core/Profile.js';   // [C136] the mech paint goes with the pilot (looks only)
import { DEFENSE_OPTION_ORDER, defenseOptions, defenseOptionsHtml } from './defenseOptions.js';   // [C78]
import { pilotSkillState } from '../progression/skills.js';   // [C16] own pilot { name, level, skills } to the lobby
import { loadLoadoutData } from '../loadout/data.js';
import { activeUsable } from '../loadout/progress.js';
import { validateLoadout } from '../loadout/loadout.js';   // [C67] saved slots to the lobby
import { esc } from './HangarFormat.js';
import { loadPortraitCatalog, portraitCatalogNow } from '../portraits/data.js';   // [C87] pilot portraits in the lobby
import { pilotPortraitId, portraitFaceHtml } from '../portraits/html.js';
import { voteRules, withFactions } from '../net/steelfrontVote.js';   // [C128] Steelfront faction vote
import { SteelfrontVoteDialog } from './SteelfrontVoteDialog.js';

const VIEW = Object.freeze({ MENU: 'menu', BUSY: 'busy', LOBBY: 'lobby' });
// room code in the lobby: big, monospace, selectable (read out to friends). Own style: .menu-title is hidden outside
// the home screen (menu.css)
const ROOM_CODE_STYLE = 'margin:4px 0 14px;font-family:ui-monospace,Consolas,monospace;font-size:clamp(34px,7vw,56px);'
  + 'font-weight:700;letter-spacing:0.25em;line-height:1.1;color:var(--menu-accent);user-select:all;';
// [C7d] link message over the arena (a network match whose link fails / a player whose mech the host's AI took over)
const NOTICE_STYLE = `position:fixed;left:50%;top:${NET_LINK.noticeTop};transform:translateX(-50%);z-index:${NET_LINK.noticeZIndex};`
  + `max-width:${NET_LINK.noticeMaxWidth};box-sizing:border-box;text-align:center;pointer-events:auto;`
  + 'color:var(--menu-text,#dfe9ea);font:15px/1.45 var(--menu-font,sans-serif);';   // [C137] plate + border = the frame .p9.sym (RTS #match-pause card)
const NOTICE_LINE_STYLE = 'margin:0 0 6px;';

async function loadJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`net: cannot load ${url} (${res.status})`);
  return res.json();
}

const balanceUrl = () => new URL(NET_UI.balanceUrl, import.meta.url);
const defenseUrl = () => new URL(NET_UI.defenseUrl, import.meta.url);   // [C26]
const hunterUrl = () => new URL(NET_UI.hunterUrl, import.meta.url);     // [C105] Monster Hunter
const steelfrontUrl = () => new URL(NET_UI.steelfrontUrl, import.meta.url);   // [C123] Steelfront

function savedName() {
  try { return localStorage.getItem(NET_UI.nameStorageKey) ?? ''; } catch { return ''; }
}

function saveName(name) {
  try { localStorage.setItem(NET_UI.nameStorageKey, name); } catch { /* storage off: the name is just not kept */ }
}

const errorText = (err) => (err?.i18nKey ? t(err.i18nKey) : (typeof err === 'string' ? t(err) : (err?.message ?? String(err))));

/** [C20] Short mode name for the public list (menu.modeShort.<id>), the full name when there is none (t returns the key) */
function shortModeName(mode) {
  const key = `menu.modeShort.${mode}`;
  const s = t(key);
  return s === key ? t(`menu.mode.${mode}`) : s;
}

/** [C20] Network modes the loaded balance has (lobby mode choice) */
const netModesOf = (balance) => NET_LOBBY.netModes.filter((id) => modeLimits(balance, id));

/**
 * [C20] Free-for-all player count to show for a mode: `current` when in range, else the mode's enemies + 1 (clamped).
 * [C29a] `range` = the player range of the map choice (choiceLimits(...).range; null = a team mode).
 */
function ffaPlayers(balance, mode, range, current) {
  if (!range) return NET_LOBBY.defaultPlayers;
  const m = balance.modes[mode];
  const want = Number.isInteger(current) ? current : (m.enemies ?? m.allies ?? 0) + 1;   // [C26] co-op: allies + 1
  return Math.max(range.min, Math.min(range.max, want));
}

/**
 * [C29a] Lobby limits of a map choice of a mode (loaded data `d`): the smallest over the maps the choice may end on
 * ({ range, maxTeamSize, soloMaxEnemies }), null while the mode's data is not there.
 */
function choiceLimits(d, mode, choice) {
  if (!d || d.mode !== mode) return null;
  return arenaChoiceLimits(d.balance, mode, arenaChoiceIds(d.balance, mode, choice).map((id) => arenaDataNow(id)));
}

/** [C29a] Team sizes capped by the map choice's largest team (unchanged when it is unknown) */
const capSizes = (sizes, max) => (max > 0 ? [Math.min(sizes[0], max), Math.min(sizes[1], max)] : sizes);

export class NetScreen {
  /**
   * @param {HTMLElement} el  menu section
   * @param {{ navigate: (screen: string) => void, onStart: (net: object) => void }} opts
   */
  constructor(el, { navigate, onStart }) {
    this.navigate = navigate;
    this.onStart = onStart;
    this.isOpen = false;
    this.inMatch = false;       // a match of this lobby runs (keep the room when the menu closes)
    this.linkWatch = null;      // [C7d] the running network driver whose link message is shown over the arena
    this.view = VIEW.MENU;
    this.status = '';
    this.error = '';
    this.name = savedName();
    this.code = '';
    this.transport = null;
    this.lobby = null;
    this.lobbyOffs = [];
    this.attempt = 0;           // +1 per connect / leave: a late connection result of an old attempt is dropped
    this.data = null;           // { base, balance, mode, arenas } of the lobby's mode (base = balance.json as loaded;
                                // [C29a] arenas = the map ids it offers, their data cached in ArenaDataCache.js)
    this.defenseData = null;    // [C26] data/defense.json once a co-op mode was loaded
    this.hunterData = null;     // [C105] data/hunter.json once Monster Hunter was loaded
    this.dataLoading = null;    // [C26] client: mode whose data is loading after the host changed the mode
    this.dataError = '';
    this.catalog = null;        // workshop catalog (loadouts); null = not loaded / failed (everyone gets default mechs)
    this.progression = null;    // [C16] cleaned data/progression.json (same loader as the catalog); null = no pilot bonuses
    this.catalogJob = null;
    this.isPublic = NET_DIRECTORY.defaultPublic;   // host: room listed in the public game list
    this.directory = null;      // LobbyDirectory while the menu view is shown
    this.dirOff = null;
    this.dirJob = 0;            // +1 per directory create / drop: a late create result is dropped
    this.dirWanted = false;
    this.dirFailed = false;     // the list cannot run here (no WebSocket / crypto / library)
    this.announcer = null;      // LobbyAnnouncer while a public room's lobby is open (host)
    this.annJob = 0;
    this.annWanted = false;
    this.annSig = '';
    this.renderedKey = '';
    this.listBox = null;        // the public list's box element and its last html (#renderList)
    this.listKey = '';
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onInput = (e) => this.#onInput(e);
    // [C21] a rebuild waits while a select / input is in use (an open select closed when the lobby re-rendered)
    this.renderPending = false;
    this.renderedView = '';
    this.errorKey = '';         // i18n key of a lobby error (cleared when it no longer holds: 'full' once seated)
    this.voteDialog = null;     // [C128] SteelfrontVoteDialog while a faction vote runs in the lobby
    this.onFocusOut = () => {
      if (this.renderPending) setTimeout(() => { if (this.renderPending) this.#render(); }, 0);   // focus has moved by then
    };
    // [C45] focus kept over a rebuild: the field let go after its own change (#onInput) or focused during the rebuild
    // gets the focus back; that element counts as not in use (#controlInUse) until the player touches it (pointer / key),
    // so a rebuild never waits on a control nobody operates (and an opened select is still never rebuilt - C21)
    this.refocusField = '';
    this.quietFocus = null;
    this.onTouch = (e) => {
      if (e.target === this.quietFocus) this.quietFocus = null;
      this.refocusField = '';   // the player acts again: an old "give it back" must not steal the focus later
    };
    this.attach(el);
  }

  attach(el) {
    if (this.el) this.#detach();
    this.el = el;
    el.addEventListener('click', this.onClick);
    el.addEventListener('input', this.onInput);
    el.addEventListener('change', this.onInput);
    el.addEventListener('focusout', this.onFocusOut);
    el.addEventListener('pointerdown', this.onTouch, true);   // [C45]
    el.addEventListener('keydown', this.onTouch, true);
    this.renderedKey = '';
    if (this.isOpen) this.#render();
  }

  #detach() {
    this.el.removeEventListener('click', this.onClick);
    this.el.removeEventListener('input', this.onInput);
    this.el.removeEventListener('change', this.onInput);
    this.el.removeEventListener('focusout', this.onFocusOut);
    this.el.removeEventListener('pointerdown', this.onTouch, true);
    this.el.removeEventListener('keydown', this.onTouch, true);
  }

  /**
   * Shown (also after a match: the lobby is still there). [C45] The host reopened it when its match ended (#driverGone;
   * again here, harmless); a client waits for the host's reopened state (lobby.backFromMatch) and shows that meanwhile.
   */
  open() {
    this.isOpen = true;
    if (this.inMatch) {
      this.inMatch = false;
      if (this.lobby?.isHost) this.lobby.reopen();
      else this.lobby?.backFromMatch();
    }
    this.renderedKey = '';
    this.#render();
    if (!portraitCatalogNow()) {   // [C87] faces of the lobby rows; the own portrait id is known only with the data
      loadPortraitCatalog().then(() => {
        const pilot = this.#myPilot();
        if (pilot && this.lobby) this.lobby.setPilot(pilot);
        this.renderedKey = '';
        this.#render();
      });
    }
  }

  /** Hidden: outside a match the room is left */
  close() {
    this.isOpen = false;
    if (!this.inMatch) this.#leave();
    this.#syncDirectory();
    this.#syncVote();   // [C128] the dialog goes with the screen
  }

  dispose() {
    this.isOpen = false;
    this.#unwatchDriver(null);
    this.#leave();   // [C128] also the vote dialog
    this.#syncDirectory();
    if (this.el) this.#detach();
    this.renderPending = false;
    this.quietFocus = null;
    this.el = null;
  }

  // ---------------------------------------------------------------- actions

  async #host() {
    if (this.view === VIEW.BUSY) return;
    const attempt = this.#busy('net.status.connecting');
    try {
      const data = await this.#loadData(NET_LOBBY.netModes[0]);
      const transport = await this.#transport();
      if (attempt !== this.attempt) return;
      await this.#loadCatalog();
      if (attempt !== this.attempt) return;
      const lim = modeLimits(data.balance, data.mode);   // [C20] the mode's format; players / bots defaults
      const lobby = await Lobby.host(transport, { name: this.name, mode: data.mode, sizes: [NET_LOBBY.defaultTeamSize,
        NET_LOBBY.defaultTeamSize], loadout: this.#myLoadout(), format: lim?.format ?? MATCH_FORMAT.TEAMS,
        players: ffaPlayers(data.balance, data.mode, choiceLimits(data, data.mode, RANDOM_ARENA)?.range ?? null, null),
        bots: NET_LOBBY.defaultBots, arena: RANDOM_ARENA,   // [C29a] the map choice starts at Random
        pilot: this.#myPilot(), pilotBonus: true,            // [C16] pilot bonuses on by default
        defense: defenseOptions(getArenaSetup()) });         // [C78] Defense options: the last ones (offline or lobby)
      if (attempt !== this.attempt) { lobby.dispose(); return; }   // cancelled meanwhile
      this.#enterLobby(lobby);
    } catch (err) {
      if (attempt === this.attempt) this.#fail(err);
    }
  }

  async #join() {
    if (this.view === VIEW.BUSY) return;
    const code = normalizeCode(this.code);
    if (!code) { this.error = t('net.error.badCode'); this.renderedKey = ''; this.#render(); return; }
    const attempt = this.#busy('net.status.waiting');
    try {
      this.#loadCatalog();   // started before the lobby view: Ready stays disabled until the loadout can go to presence
      const transport = await this.#transport();
      if (attempt !== this.attempt) return;
      const lobby = await Lobby.join(transport, code, { name: this.name, loadout: this.#myLoadout(), pilot: this.#myPilot() });
      if (attempt !== this.attempt) { lobby.dispose(); return; }   // cancelled meanwhile
      this.#enterLobby(lobby);
      // the loadout goes to presence once the catalog is there (Ready waits for the data, so the host has it at start)
      this.#loadCatalog().then(() => {
        if (this.lobby !== lobby) return;
        lobby.setLoadout(this.#myLoadout());
        lobby.setPilot(this.#myPilot());   // [C16] the level / validated skills need the progression data
        this.#render();
      });
      this.#loadData(lobby.state?.mode ?? NET_LOBBY.netModes[0]).catch((err) => {
        this.dataError = errorText(err);
        this.renderedKey = '';
        this.#render();
      });
    } catch (err) {
      if (attempt === this.attempt) this.#fail(err);
    }
  }

  async #transport() {
    if (this.transport) return this.transport;
    const tr = await createTransport();
    if (!tr) throw Object.assign(new Error('net.error.noNetwork'), { i18nKey: 'net.error.noNetwork' });
    this.transport = tr;
    return tr;
  }

  /**
   * [C26] Balance a mode runs on: the base balance.json, a co-op mode (Defense) + balance.defense (data/defense.json,
   * loaded once), exactly as Arena.js builds it for single player - host and clients take the data fingerprint over it.
   */
  async #modeBalance(base, mode) {
    const lim = modeLimits(base, mode);
    if (lim?.steelfront) {   // [C123] Steelfront: data/steelfront.json as balance.steelfront (planMatch builds the start kit on it)
      this.steelfrontData ??= await loadJson(steelfrontUrl());
      // [C125] the jungle's monsters (src/sim/steelfrontJungle.js) as balance.steelfrontMonsters, as Arena.js single player:
      // host and clients join the same data (the fingerprint covers it; the monster type indexes travel in the snapshot)
      this.defenseData ??= await loadJson(defenseUrl());
      this.hunterData ??= await loadJson(hunterUrl());
      return { ...base, steelfront: this.steelfrontData, steelfrontMonsters: { defense: this.defenseData, hunter: this.hunterData } };
    }
    if (!lim?.coop) return base;
    if (lim.hunter) {   // [C105] Monster Hunter: data/hunter.json as balance.defense (same schema)
      this.hunterData ??= await loadJson(hunterUrl());
      return { ...base, defense: this.hunterData };
    }
    this.defenseData ??= await loadJson(defenseUrl());
    return { ...base, defense: this.defenseData };
  }

  /**
   * Game data of a mode (balance + its arenas), loaded once per lobby; [C20] a mode change reuses the balance.
   * [C29a] every map the mode offers (choiceArenas) is loaded into ArenaDataCache.js: limits of the choice, the host's start.
   */
  async #loadData(mode) {
    if (this.data?.mode === mode) return this.data;
    const base = this.data?.base ?? await loadJson(balanceUrl());
    const balance = await this.#modeBalance(base, mode);
    const id = resolveMatch(balance, mode).mode;   // unknown mode -> the default one
    const arenas = choiceArenas(balance, id);
    await loadArenasData(arenas);
    this.data = { base, balance, mode: id, arenas };
    this.dataError = '';
    if (this.isOpen) { this.renderedKey = ''; this.#render(); }
    return this.data;
  }

  /**
   * Workshop catalog (shared loader of the hangar, src/loadout/data.js); resolves null when it cannot be loaded
   * (network play goes on with the default mechs). Never rejects.
   */
  #loadCatalog() {
    if (this.catalog) return Promise.resolve(this.catalog);
    this.catalogJob ??= loadLoadoutData().then((d) => {
      this.catalog = d.catalog;
      this.progression = d.progression ?? null;   // [C16]
      return this.catalog;
    }).catch((err) => {
      console.warn('[crew] net: workshop data not loaded, default mechs', err);
      this.catalogJob = null;   // next lobby tries again
      return null;
    });
    return this.catalogJob;
  }

  /** The active workshop loadout when it is usable (valid, owned), else null (= the mode's default mech) */
  #myLoadout() {
    const progress = getProgress();
    return this.catalog && progress?.active && activeUsable(progress, this.catalog) ? progress.active : null;
  }

  /** [C67] The valid saved workshop slots (in slot order, at most NET_LOADOUT.maxChoices; [] before the catalog is loaded) */
  #mySavedLoadouts() {
    const progress = getProgress();
    if (!this.catalog || !Array.isArray(progress?.slots)) return [];
    return progress.slots.filter((s) => s && validateLoadout(this.catalog, s, { owned: progress.owned }).ok);
  }

  /**
   * [C16] The active pilot for the lobby: { name, level, skills } (level from XP, skills validated with the progression data),
   * null without a pilot or before the progression data is loaded (the join sends it again once the data is there)
   */
  #myPilot() {
    const pilot = getActivePilot();
    if (!pilot || !this.progression) return null;
    const { level, skills } = pilotSkillState(this.progression, pilot);
    return { name: pilot.name, level, skills, portrait: pilotPortraitId(pilot) ?? '',   // [C87] the portrait id (looks only)
      paint: getPaint() };   // [C136] the chosen mech paint (co-op / free for all; looks only)
  }

  /** [C16] A pilot level from another peer as shown: capped at the data's maxLevel (a cheat's "lv. 999" shows as the cap) */
  #shownLevel(level) {
    return Math.min(level, this.progression?.levels?.maxLevel ?? level);
  }

  #enterLobby(lobby) {
    this.lobby = lobby;
    // [C67] the saved workshop slots go along (team deathmatch: picked at a respawn; other modes ignore them)
    this.#loadCatalog().then(() => { if (this.lobby === lobby) lobby.setLoadouts(this.#mySavedLoadouts()); }).catch(() => {});
    this.view = VIEW.LOBBY;
    this.error = '';
    this.status = '';
    this.lobbyOffs.push(
      lobby.on('state', () => {
        // [C21] "room full" is stale once the host seated us (it enlarged the room / a slot freed up)
        if (this.errorKey === LOBBY_ERROR.full && this.error === t(LOBBY_ERROR.full) && lobby.mySlot > 0) { this.error = ''; this.errorKey = ''; this.renderedKey = ''; }
        // [C26] a client follows the host's mode change with its data (difficulty default, Defense data before the start)
        const mode = lobby.state?.mode;
        if (!lobby.isHost && mode && this.data && this.data.mode !== mode && this.dataLoading !== mode) {
          this.dataLoading = mode;
          this.#loadData(mode).catch((err) => { this.dataError = errorText(err); })
            .finally(() => { if (this.dataLoading === mode) this.dataLoading = null; });
        }
        this.#syncAnnouncer();
        if (this.isOpen) this.#render();
        else this.#syncVote();   // [C128] (#render syncs it while open)
      }),
      lobby.on('voteDone', (r) => this.#startMatch(r)),   // [C128] host: fallback - nobody pressed Start after the result
      lobby.on('start', (start) => this.#started(start)),
      lobby.on('error', (key) => this.#lobbyError(key)),
    );
    this.renderedKey = '';
    this.#render();
    this.#syncAnnouncer();
  }

  #lobbyError(key) {
    if (key === 'net.error.hostLeft') {
      this.#leave();
      this.view = VIEW.MENU;
    }
    this.error = t(key);
    this.errorKey = key;
    if (this.isOpen) { this.renderedKey = ''; this.#render(); }
  }

  /** 'start' of the lobby (host: inside the Start click; client: from the network) */
  async #started(start) {
    if (!start || this.inMatch) return;
    const lobby = this.lobby;
    try {
      let data = this.data;
      if (!data || data.mode !== start.mode) {
        if (lobby.isHost) throw new Error('net: start without the lobby data');
        data = await this.#loadData(start.mode);   // [C26] Defense data for a co-op mode
      }
      // [C29a] the round's map (start.arena): cached with the mode's maps; a client loads it when it is missing
      let arenaData = arenaDataNow(start.arena);
      if (!arenaData) {
        if (lobby.isHost) throw new Error('net: start without the arena data');
        arenaData = await loadArenaData(start.arena);
      }
      // [C7c] loadouts of the payload -> patched balance (the host has its catalog already: no await before onStart,
      // which must stay inside the host's click)
      const catalog = this.catalog ?? (start.mechs.some((m) => m.loadout) && !lobby.isHost ? await this.#loadCatalog() : null);
      if (!catalog && start.mechs.some((m) => m.loadout)) {   // the host sent loadouts, our workshop data did not load
        throw Object.assign(new Error('net.error.workshopData'), { i18nKey: 'net.error.workshopData' });
      }
      // [C128] the faction vote's result (start.factions) as the Steelfront teams' factions, exactly as the host built it
      const base = start.factions ? withFactions(data.balance, start.factions) : data.balance;
      const balance = startBalance(base, catalog, start, this.progression);   // [C16] + pilot bonuses (start.pilotBonus)
      if (dataFingerprint(balance, arenaData) !== start.dataHash) {
        throw Object.assign(new Error('net.error.dataMismatch'), { i18nKey: 'net.error.dataMismatch' });
      }
      if (this.lobby !== lobby) return;   // left meanwhile
      this.inMatch = true;
      // synchronous for the host's click; an arena that fails later comes back through MainMenu.afterArena -> open()
      this.onStart?.({ lobby, start, balance, arenaData,
        onDriver: (driver) => this.#watchDriver(driver), onDriverGone: (driver) => this.#driverGone(driver) });   // [C7d], [C45]
    } catch (err) {
      this.inMatch = false;
      // [C45] the host failed after lobby.start() (state already "started"): reopen, the clients must not wait for a
      // match that never ran
      if (lobby?.isHost && this.lobby === lobby) lobby.reopen();
      this.error = errorText(err);
      if (this.isOpen) { this.renderedKey = ''; this.#render(); }
    }
  }

  /**
   * Host: Start. [C128] Steelfront: the first call (the button) opens the faction vote; the lobby's 'voteDone' calls it again
   * with the result `voted` = { factions, seed } and the match starts on it.
   */
  #startMatch(voted = null) {
    const lobby = this.lobby;
    if (!lobby?.isHost || !this.data || this.data.mode !== lobby.state.mode) {   // [C20] mode data still loading
      if (voted) lobby?.cancelVote();   // [C128] never leave a finished vote hanging
      return;
    }
    const sf = modeLimits(this.data.balance, lobby.state.mode)?.steelfront === true;
    if (sf && !voted) {   // [C128] vote first
      const r = lobby.startVote({ rules: voteRules(this.data.balance.steelfront) });
      if (r.error) { this.error = t(r.error); this.renderedKey = ''; this.#render(); }
      return;
    }
    const round = (lobby.startedRound % NET_LOBBY.maxRound) + 1;
    // [C29a] the round's map: Random is decided anew on every start (each rematch from the lobby), outside the simulation
    const arena = pickArena(this.data.balance, lobby.state.mode, lobby.state.arena, Math.random);
    const arenaData = arena ? arenaDataNow(arena) : null;
    const vote = sf && voted ? { factions: voted.factions, seed: voted.seed, afterVote: true } : {};   // [C128]
    const balance = vote.factions ? withFactions(this.data.balance, vote.factions) : this.data.balance;
    const res = arenaData ? lobby.start({ balance, arenaData, arena, catalog: this.catalog, round,
      progression: this.progression, ...vote })   // [C16] pilots checked and their bonuses built by the host
      : { error: SETUP_ERROR.arena };
    if (res.error) {
      if (voted) lobby.cancelVote();   // [C128] back to the lobby (the vote is over, the start failed)
      this.error = t(res.error); this.renderedKey = ''; this.#render();
    }
  }

  /** [C128] The vote dialog follows the lobby: open while a vote runs (seated or not), closed otherwise */
  #syncVote() {
    const lobby = this.lobby;
    const st = lobby?.state;
    const view = lobby && st && !st.started && this.isOpen && this.view === VIEW.LOBBY ? lobby.voteView() : null;
    if (!view) {
      this.voteDialog?.dispose();
      this.voteDialog = null;
      return;
    }
    if (!this.voteDialog) {
      this.voteDialog = new SteelfrontVoteDialog({
        catalog: this.catalog,
        onVote: (id) => { if (this.lobby?.vote(id)) this.#syncVote(); },
        onCancel: () => {
          if (this.lobby?.isHost) this.lobby.cancelVote();
          else { this.#leave(); this.error = ''; this.renderedKey = ''; this.#render(); }
        },
        cancelKey: lobby.isHost ? 'sf.vote.cancel' : 'net.lobby.leave',
        // [C128 round 3] host: Start in the result phase = the match starts inside this click (the user gesture main.js
        // wants); the lobby's 'voteDone' is only the fallback. Clients wait for the host (countdown).
        onStart: lobby.isHost ? () => { const o = this.lobby?.voteOutcome(); if (o) this.#startMatch(o); } : null,
      });
    }
    const mine = st.slots.find((s) => s.peerId === lobby.selfId);
    const ourTeam = mine ? slotTeam(mine.slot) : 0;
    let bots = 0;
    for (const slot of lobbyBotSlots(st)) if (slotTeam(slot) === ourTeam) bots++;
    const name = (slot) => st.slots[slot - 1]?.name || t('net.lobby.player', { n: slot });
    this.voteDialog.update({ ...view, ourTeam, bots: mine ? bots : 0,
      team: view.team ? view.team.map((e) => ({ ...e, name: name(e.slot) })) : [] });
  }

  /** [C29a] Host: another map choice (Random / a map of the mode); team sizes and free-for-all players follow its limits */
  #setArena(choice) {
    const lobby = this.lobby;
    const d = this.data;
    const st = lobby?.state;
    if (!lobby?.isHost || !d || d.mode !== st.mode || st.started) return;
    const arena = keepArenaChoice(d.balance, st.mode, choice);
    const lim = choiceLimits(d, st.mode, arena);
    lobby.setOptions({ arena, players: ffaPlayers(d.balance, st.mode, lim?.range ?? null, st.players),
      sizes: capSizes(st.sizes, lim?.maxTeamSize ?? 0) });
  }

  /** Host: a player (or itself) to the other team - a free active slot there, else swap with its first slot */
  #moveToOtherTeam(peerId) {
    const st = this.lobby?.state;
    if (!st || isSlotList(st)) return;   // [C20] no teams in a free for all / [C26] co-op
    const from = st.slots.find((s) => s.peerId === peerId);
    if (!from) return;
    const team = 1 - slotTeam(from.slot);
    const active = st.slots.filter((s) => slotTeam(s.slot) === team && lobbySlotActive(st, s.slot));
    const to = active.find((s) => !s.peerId) ?? active[0];
    if (to) this.lobby.assignSlot(peerId, to.slot);
  }

  /** [C20] Host: another mode (its format; free for all: keeps the player count in range) once its data are loaded */
  #setMode(mode) {
    const lobby = this.lobby;
    if (!lobby?.isHost || !NET_LOBBY.netModes.includes(mode)) return;
    this.#loadData(mode).then((d) => {
      if (this.lobby !== lobby || d.mode !== mode) return;
      const lim = modeLimits(d.balance, mode);
      if (!lim) return;
      // [C29a] the map choice stays when the new mode offers it (else Random); limits of that choice
      const arena = keepArenaChoice(d.balance, mode, lobby.state.arena);
      const cl = choiceLimits(d, mode, arena);
      // [C128] Steelfront is 4 v 4 (user 2026-12-15): the sizes go to the map's maximum, free slots are bots
      const sizes = lim.steelfront ? [NET_LOBBY.maxTeamSize, NET_LOBBY.maxTeamSize] : lobby.state.sizes;
      lobby.setOptions({ mode, format: lim.format, players: ffaPlayers(d.balance, mode, cl?.range ?? null, lobby.state.players),
        sizes: capSizes(sizes, cl?.maxTeamSize ?? 0), arena });
    }).catch((err) => {
      this.dataError = errorText(err);
      this.renderedKey = '';
      this.#render();
    });
  }

  /** Shows a status while connecting; returns the attempt number (a cancel / leave starts a new one) */
  #busy(statusKey) {
    this.view = VIEW.BUSY;
    this.status = t(statusKey);
    this.error = '';
    this.renderedKey = '';
    this.#render();
    return ++this.attempt;
  }

  #fail(err) {
    this.#leave();
    this.view = VIEW.MENU;
    this.error = errorText(err);
    this.renderedKey = '';
    if (this.isOpen) this.#render();
  }

  // ---------------------------------------------------------------- public game list (block C7c)

  /** Viewer of the public list: runs while the menu view is shown (called after every render and on close) */
  #syncDirectory() {
    const want = this.isOpen && this.view === VIEW.MENU;
    if (want === this.dirWanted) return;
    this.dirWanted = want;
    const job = ++this.dirJob;
    if (!want) { this.#dropDirectory(); return; }
    this.dirFailed = false;
    LobbyDirectory.create().then((dir) => {
      if (!dir) {   // no WebSocket / crypto / library: the list says it is unavailable
        if (job === this.dirJob) { this.dirFailed = true; this.#renderList(); }
        return;
      }
      if (job !== this.dirJob) { dir.dispose(); return; }
      this.directory = dir;
      this.dirOff = dir.onChange(() => { if (this.isOpen) this.#renderList(); });
      this.#renderList();
    }).catch((err) => console.warn('[crew] net: game list failed', err));
  }

  #dropDirectory() {
    this.dirOff?.();
    this.dirOff = null;
    this.directory?.dispose();
    this.directory = null;
  }

  /** Info of the own room for the announcer (null = nothing to announce) */
  #announceInfo() {
    const st = this.lobby?.state;
    if (!this.lobby?.isHost || !st || st.started) return null;
    const n = st.slots.filter((s) => s.peerId && lobbySlotActive(st, s.slot)).length;
    // [C16] the list shows the host's pilot name and level (lv), else the lobby name without a level
    const pilot = this.lobby.pilot?.name ? this.lobby.pilot : null;
    const host = pilot?.name || this.lobby.name;
    const lv = pilot?.level ?? 0;
    if (isSlotList(st)) return { code: st.code, host, mode: st.mode, f: st.format, a: st.players, b: 0, n, lv };   // [C20] [C26]
    return { code: st.code, host, mode: st.mode, f: MATCH_FORMAT.TEAMS, a: st.sizes[0], b: st.sizes[1], n, lv };
  }

  /** Host: announce a public room while its lobby is open (not during a match, not when private) */
  #syncAnnouncer() {
    const lobby = this.lobby;
    const want = !!lobby?.isHost && this.isPublic && this.view === VIEW.LOBBY && !lobby.state?.started;
    if (want !== this.annWanted) {
      this.annWanted = want;
      const job = ++this.annJob;
      this.annSig = '';
      if (!want) {
        this.announcer?.close().catch(() => {});   // tells the lists the room is gone
        this.announcer = null;
        return;
      }
      LobbyAnnouncer.create(() => this.#announceInfo()).then((ann) => {
        if (!ann) return;
        if (job !== this.annJob) { ann.dispose(); return; }
        this.announcer = ann;
      }).catch((err) => console.warn('[crew] net: announcer failed', err));
      return;
    }
    if (!want || !this.announcer) return;
    const i = this.#announceInfo();
    const sig = i ? `${i.host}|${i.mode}|${i.f}|${i.a}|${i.b}|${i.n}|${i.lv}` : '';
    if (sig !== this.annSig) { this.annSig = sig; this.announcer.update(); }
  }

  /** Leaves the room and closes the transport */
  #leave() {
    this.view = VIEW.MENU;    // the announcer below sees the lobby is gone
    this.#syncAnnouncer();
    for (const off of this.lobbyOffs) off();
    this.lobbyOffs.length = 0;
    this.voteDialog?.dispose();   // [C128]
    this.voteDialog = null;
    try { this.lobby?.dispose(); } catch (err) { console.error('[crew] lobby dispose failed', err); }
    this.lobby = null;
    try { this.transport?.dispose(); } catch (err) { console.error('[crew] transport dispose failed', err); }
    this.transport = null;
    this.inMatch = false;
    this.attempt++;           // a connection still in progress is dropped when it finishes
    this.view = VIEW.MENU;
  }

  // ---------------------------------------------------------------- events

  #onClick(e) {
    const btn = e.target.closest?.('[data-net]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.net;
    const lobby = this.lobby;
    if (action === 'back') { this.#leave(); this.navigate('home'); return; }
    if (action === 'host') { this.#host(); return; }
    if (action === 'join') { this.#join(); return; }
    if (action === 'joinListed') { this.code = btn.dataset.code ?? ''; this.#join(); return; }
    if (action === 'refresh') { this.directory?.refresh(); return; }
    if (action === 'leave') { this.#leave(); this.view = VIEW.MENU; this.error = ''; this.renderedKey = ''; this.#render(); return; }
    if (action === 'cancel') { this.#leave(); this.view = VIEW.MENU; this.renderedKey = ''; this.#render(); return; }
    if (!lobby) return;
    if (action === 'ready') lobby.setReady(!lobby.ready);
    else if (action === 'start') this.#startMatch();
    else if (action === 'move') this.#moveToOtherTeam(btn.dataset.peer);
    this.renderedKey = '';
    this.#render();
  }

  #onInput(e) {
    this.#applyInput(e);
    // [C21] a choice made (select closed, slider released): let go of the focus so a rebuild held back while the
    // control was in use (#controlInUse) runs now and shows the new options; [C45] the rebuild gives it back (#restoreFocus)
    if (e.type === 'change' && (e.target.tagName === 'SELECT' || e.target.type === 'range')) {
      const field = e.target.dataset?.netField ?? '';
      e.target.blur?.();
      if (this.renderPending) this.refocusField = field;   // rebuilt on the focusout: #render gives the focus back
      else this.#restoreFocus(field);   // nothing held back: back at once (a later rebuild keeps it, it is not "in use")
    }
  }

  #applyInput(e) {
    const f = e.target.dataset?.netField;
    if (!f) return;
    const v = e.target.value;
    if (f === 'name') { this.name = v; saveName(v); return; }   // no re-render while typing
    if (f === 'code') { this.code = v; return; }
    if (f === 'visibility') { this.isPublic = v === 'public'; this.#syncAnnouncer(); return; }
    if (f === 'players' && e.type === 'input') {   // [C20] slider dragged: the number only, the lobby on release
      const out = e.target.parentElement?.querySelector('output');
      if (out) out.textContent = v;
      return;
    }
    const lobby = this.lobby;
    if (!lobby?.isHost || e.type !== 'change') return;
    const st = lobby.state;
    if (f === 'sizeA') lobby.setOptions({ sizes: [Number(v), st.sizes[1]] });
    else if (f === 'sizeB') lobby.setOptions({ sizes: [st.sizes[0], Number(v)] });
    else if (f === 'difficulty') lobby.setOptions({ difficulty: v });
    else if (f === 'mode') this.#setMode(v);                       // [C20]
    else if (f === 'arena') this.#setArena(v);                     // [C29a]
    else if (f === 'players') lobby.setOptions({ players: Number(v) });
    else if (f === 'bots') lobby.setOptions({ bots: e.target.checked === true });
    else if (f === 'noPilotBonus') lobby.setOptions({ pilotBonus: e.target.checked !== true });   // [C16] "no pilot bonuses"
    else if (DEFENSE_OPTION_ORDER.includes(f)) {   // [C78] Defense options: the lobby and the remembered setup (same as offline)
      const on = e.target.checked === true;
      lobby.setOptions({ [f]: on });
      saveArenaSetup({ [f]: on });
    }
  }

  // ---------------------------------------------------------------- render

  #render() {
    if (!this.el || !this.isOpen) return;
    let html;
    if (this.view === VIEW.LOBBY && this.lobby?.state) html = this.lobby.waitingForHost ? this.#waitHostHtml() : this.#lobbyHtml();   // [C45]
    else if (this.view === VIEW.BUSY) html = this.#busyHtml();
    else html = this.#menuHtml();
    if (html !== this.renderedKey) {   // unchanged (the lobby state is republished periodically): keep the DOM
      // [C21] a select / slider / text field in use keeps its DOM (an open select would close): rebuilt on focusout;
      // a view change (lobby -> menu ...) always rebuilds
      if (this.view === this.renderedView && this.#controlInUse()) this.renderPending = true;
      else {
        const field = this.#focusedField() || this.refocusField;   // [C45] read before the old DOM goes
        this.refocusField = '';
        this.renderedKey = html;
        this.renderedView = this.view;
        this.renderPending = false;
        this.el.innerHTML = html;
        this.#restoreFocus(field);
      }
    }
    this.#patchLinks();
    this.#syncDirectory();
    this.#renderList();
    this.#syncVote();   // [C128]
  }

  /**
   * [C21] Is a form control of this screen focused (open select, slider drag, typing)? Checkboxes act at once.
   * [C45] The control the focus was given back to (#restoreFocus) is not in use until the player touches it.
   */
  #controlInUse() {
    const a = this.el.ownerDocument?.activeElement;
    if (!a || !this.el.contains(a) || a === this.quietFocus) return false;
    return a.tagName === 'SELECT' || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'checkbox');
  }

  /** [C45] data-net-field of the focused control of this screen ('' = none) */
  #focusedField() {
    const a = this.el.ownerDocument?.activeElement;
    return a && a !== this.el && this.el.contains(a) ? (a.dataset?.netField ?? '') : '';
  }

  /**
   * [C45] After a rebuild: the focus back on the control with the same data-net-field (not opened, no scroll) - the host
   * goes on with the keyboard / gamepad after its own change. Nothing when the new view has no such control.
   */
  #restoreFocus(field) {
    this.quietFocus = null;
    if (!field) return;
    const el = this.el.querySelector(`[data-net-field="${field}"]`);
    if (!el || el.disabled) return;
    el.focus({ preventScroll: true });
    if (this.el.ownerDocument?.activeElement === el) this.quietFocus = el;
  }

  /** [C21] Link texts of the lobby rows (ping / via change every probe) written into their own spans, no rebuild */
  #patchLinks() {
    const st = this.view === VIEW.LOBBY ? this.lobby?.state : null;
    if (!st) return;
    for (const s of st.slots) {
      if (!s.peerId || s.peerId === st.hostId) continue;
      const span = this.el.querySelector(`[data-net-link="${s.slot}"]`);
      if (!span) continue;
      const text = ` · ${this.#linkText(s)}`;
      if (span.textContent !== text) span.textContent = text;
    }
  }

  /** The public list box only (a list change must not redraw the inputs the player is typing into) */
  #renderList() {
    const box = this.view === VIEW.MENU ? this.el?.querySelector('[data-net-list]') : null;
    if (!box) { this.listBox = null; return; }
    const html = this.#listHtml();
    if (box === this.listBox && html === this.listKey) return;
    this.listBox = box;
    this.listKey = html;
    box.innerHTML = html;
  }

  #listHtml() {
    const dir = this.directory;
    const state = dir ? dir.state() : (this.dirWanted && !this.dirFailed ? 'connecting' : 'offline');
    const entries = dir ? dir.entries() : [];
    let status = '';
    if (state === 'offline') status = t('net.list.offline');
    else if (entries.length === 0) status = t(state === 'connecting' ? 'net.list.connecting' : 'net.list.empty');
    const rows = entries.map((e) => {
      const mode = shortModeName(e.mode);   // [C20] "FFA 3/6"
      // [C16] "name · lv. N" when the host announced its pilot's level
      const host = e.host ? (e.lv > 0 ? t('net.lobby.pilot', { name: e.host, level: this.#shownLevel(e.lv) }) : e.host) : t('net.list.unnamed');
      const note = !e.compatible ? t('net.list.incompatible') : (e.full ? t('net.list.full') : '');
      const can = e.compatible && !e.full;
      // [C20] "FFA 3/6", [C26] "Obrana 2/4"
      const info = t(e.ffa || e.coop ? 'net.list.infoFfa' : 'net.list.info', { mode, n: e.n, max: e.max, a: e.a, b: e.b });
      return `<div class="setting-row"><span>${esc(host)}</span>
        <span class="menu-muted">${esc(info)}${note ? ` ${esc(note)}` : ''}</span>
        <button class="menu-btn" data-net="joinListed" data-code="${esc(e.code)}"${can ? '' : ' disabled'}>${t('net.menu.join')}</button></div>`;
    }).join('');
    return `${rows}${status ? `<p class="menu-muted">${esc(status)}</p>` : ''}`;
  }

  #errorHtml() {
    return this.error ? `<p class="menu-warn" role="alert">${esc(this.error)}</p>` : '';
  }

  #menuHtml() {
    return `
      <h2>${t('net.menu.title')}</h2>
      <label class="setting-row"><span>${t('net.menu.name')}</span>
        <input type="text" data-net-field="name" maxlength="${NET_LOBBY.nameMaxLength}" value="${esc(this.name)}" autocomplete="off"></label>
      ${this.#visibilityHtml()}
      <div class="menu-actions">
        <button class="menu-btn primary" data-net="host">${t('net.menu.host')}</button>
      </div>
      <p class="row-label">${t('net.list.title')}</p>
      <div data-net-list></div>
      <div class="menu-actions"><button class="menu-btn" data-net="refresh">${t('net.list.refresh')}</button></div>
      <label class="setting-row"><span>${t('net.menu.code')}</span>
        <input type="text" data-net-field="code" maxlength="${NET.codeLength + 2}" value="${esc(this.code)}"
          autocomplete="off" autocapitalize="characters"></label>
      <div class="menu-actions">
        <button class="menu-btn" data-net="back">${t('common.back')}</button>
        <button class="menu-btn primary" data-net="join">${t('net.menu.join')}</button>
      </div>
      ${this.#errorHtml()}`;
  }

  /** Host choice: public (in the game list) or private (code only) */
  #visibilityHtml() {
    const opt = (v, key) => `<option value="${v}"${(v === 'public') === this.isPublic ? ' selected' : ''}>${t(key)}</option>`;
    return `<label class="setting-row"><span>${t('net.menu.visibility')}</span><select data-net-field="visibility">
      ${opt('public', 'net.menu.public')}${opt('private', 'net.menu.private')}</select></label>`;
  }

  #busyHtml() {
    return `
      <h2>${t('net.menu.title')}</h2>
      <p class="menu-muted">${esc(this.status)}</p>
      <div class="menu-actions"><button class="menu-btn" data-net="cancel">${t('net.lobby.leave')}</button></div>`;
  }

  #lobbyHtml() {
    const lobby = this.lobby;
    const st = lobby.state;
    const host = lobby.isHost;
    const d = this.data;
    const limits = choiceLimits(d, st.mode, st.arena);   // [C29a] limits of the map choice (Random: smallest of the mode)
    const max = limits ? limits.maxTeamSize : NET_LOBBY.maxTeamSize;
    const ffa = isSlotList(st);   // [C20] one slot list without teams ([C26] also co-op)
    const bots = fillsBots(st);
    const botSlots = lobbyBotSlots(st);   // [C67] free slots a bot takes (teams: always balanced, bots on = up to the maximum)
    const row = (s) => {
      const me = s.peerId === lobby.selfId;
      const tags = [];
      if (s.peerId === st.hostId) tags.push(t('net.lobby.host'));
      if (me) tags.push(t('net.lobby.you'));
      // [C16] the player's pilot: "Kapitán · úr. 7" under the name (level 0 = no pilot / older data)
      const pilot = s.peerId && s.level > 0
        ? `<small class="net-pilot">${esc(t('net.lobby.pilot', { name: s.pilotName || '-', level: this.#shownLevel(s.level) }))}</small>` : '';
      // [C87] a human's portrait (unknown id = silhouette); bots none
      const face = s.peerId ? portraitFaceHtml(s.portrait || null, { size: 'lobby' }) : '';
      const name = s.peerId ? `${face}${esc(s.name || t('net.lobby.player', { n: s.slot }))} ${esc(tags.join(' '))}${pilot}`
        : esc(t(botSlots.has(s.slot) ? 'net.lobby.bot' : 'net.lobby.empty'));   // [C20] / [C67] a free slot: bot or empty
      const ready = s.peerId ? (s.ready ? t('net.lobby.ready') : t('net.lobby.notReady')) : '';
      // [C7d] the host's probe of this player; [C21] its text is patched into the span (#patchLinks), not part of the
      // html compared for a rebuild - pings change every probe and a rebuild closed an open select
      const link = s.peerId && s.peerId !== st.hostId ? `<span data-net-link="${s.slot}"></span>` : '';
      const move = host && s.peerId && !ffa ? `<button class="menu-btn" data-net="move" data-peer="${esc(s.peerId)}">${t('net.lobby.move')}</button>` : '';
      // [C45] net-slot: own row layout (menu.css), the "Other team" button stays inside the card
      return `<div class="setting-row net-slot"><span>${name}</span><span class="menu-muted">${esc(ready)}${link}</span>${move}</div>`;
    };
    // [C21] humans / active slots per list ("Tým B (1/1)"): a full team shows why it has no free slot
    const count = (list) => ` (${list.filter((s) => s.peerId).length}/${list.length})`;
    let teams;
    if (ffa) {
      const range = limits?.range ?? null;
      const players = host && range ? `<label class="setting-row"><span>${t('net.lobby.players')}</span>
        <input type="range" data-net-field="players" min="${range.min}" max="${range.max}" step="1" value="${st.players}">
        <output>${st.players}</output></label>` : '';
      const list = st.slots.filter((s) => lobbySlotActive(st, s.slot));
      // [C26] co-op: "Obránci (2/4)"
      const heading = isCoop(st) ? 'net.lobby.coopSlots' : 'net.lobby.ffaSlots';
      teams = `<p class="row-label">${t(heading)}${count(list)}</p>${players}${list.map(row).join('')}`;
    } else {
      teams = [0, 1].map((team) => {
        // [C67] + the slots past the team size where a balancing bot plays
        const list = st.slots.filter((s) => slotTeam(s.slot) === team && (lobbySlotActive(st, s.slot) || botSlots.has(s.slot)));
        const size = host ? `<label class="setting-row"><span>${t('net.lobby.teamSize')}</span>
          <select data-net-field="${team === 0 ? 'sizeA' : 'sizeB'}">${this.#options(max, st.sizes[team])}</select></label>` : '';
        return `<p class="row-label">${t(team === 0 ? 'net.lobby.teamA' : 'net.lobby.teamB')}${count(list)}</p>${size}${list.map(row).join('')}`;
      }).join('');
    }
    const modes = d ? netModesOf(d.balance) : [];
    const modeName = (id) => t(`menu.mode.${id}`);
    const mode = host && modes.length > 1 && !st.started
      ? `<label class="setting-row"><span>${t('net.lobby.mode')}</span><select data-net-field="mode">${modes.map((id) =>
        `<option value="${esc(id)}"${id === st.mode ? ' selected' : ''}>${esc(modeName(id))}</option>`).join('')}</select></label>`
      : `<p class="menu-muted">${t('net.lobby.mode')}: ${esc(modeName(st.mode))}</p>`;
    // [C29a] map: the host chooses (Random + the mode's maps), clients see it; modes without a choice show their fixed map
    // as text (C36 QA: Defense - Předpolí)
    const mapIds = d && d.mode === st.mode && hasArenaChoice(d.balance, st.mode) ? [RANDOM_ARENA, ...choiceArenas(d.balance, st.mode)] : [];
    const shownArena = mapIds.length > 0 ? keepArenaChoice(d.balance, st.mode, st.arena) : st.arena;
    const fixedArena = d && !hasArenaChoice(d.balance, st.mode) ? d.balance.modes?.[st.mode]?.arena : null;
    const map = mapIds.length === 0
      ? (typeof fixedArena === 'string' ? `<p class="menu-muted">${t('net.lobby.map')}: ${esc(arenaName(fixedArena))}</p>` : '')
      : host && !st.started
        ? `<label class="setting-row"><span>${t('net.lobby.map')}</span><select data-net-field="arena">${mapIds.map((id) =>
          `<option value="${esc(id)}"${id === shownArena ? ' selected' : ''}>${esc(arenaName(id))}</option>`).join('')}</select></label>`
        : `<p class="menu-muted">${t('net.lobby.map')}: ${esc(arenaName(shownArena))}</p>`;
    const botsRow = host && !st.started
      ? `<label class="setting-row check"><input type="checkbox" data-net-field="bots"${bots ? ' checked' : ''}><span>${t('net.lobby.bots')}</span></label>`
      : (bots ? '' : `<p class="menu-muted">${t('net.lobby.noBots')}</p>`);
    // [C16] host option "no pilot bonuses" (default off = the pilots' skills apply); clients see a note when it is on
    const bonusOn = st.pilotBonus !== false;
    const pilotRow = host && !st.started
      ? `<label class="setting-row check"><input type="checkbox" data-net-field="noPilotBonus"${bonusOn ? '' : ' checked'}><span>${t('net.lobby.noPilotBonus')}</span></label>`
      : (bonusOn ? '' : `<p class="menu-muted">${t('net.lobby.noPilotBonusOn')}</p>`);
    // [C78] Defense options (co-op only): the host's check boxes, clients see the ones that are on
    // [C105] Monster Hunter: only "death wipes" (no building; respawn between waves is a rule there)
    const hunter = !!(d && modeLimits(d.balance, st.mode)?.hunter);
    const defenseRows = isCoop(st) ? defenseOptionsHtml(defenseOptionsOf(st), !(host && !st.started), 'data-net-field', hunter) : '';
    const levels = d ? Object.keys(d.balance.ai?.difficulty ?? {}) : [];
    const diffName = (id) => t(`menu.difficulty.${id}`);
    // [C26] clients see it read-only: the host's choice, else the mode's default (what the match will run with; in
    // Defense it also sets the monsters and the XP multiplier); [C45] only with bots or in co-op (showsDifficulty) - the
    // host keeps its select (it also drives the AI that takes over a player who left)
    const shownDiff = showsDifficulty(st)
      ? st.difficulty ?? (d && d.mode === st.mode ? d.balance.modes?.[st.mode]?.difficulty : null) ?? null : null;
    const difficulty = host && levels.length > 0
      ? `<label class="setting-row"><span>${t('net.lobby.difficulty')}</span><select data-net-field="difficulty">${levels.map((id) =>
        `<option value="${esc(id)}"${id === (st.difficulty ?? d.balance.modes?.[st.mode]?.difficulty) ? ' selected' : ''}>${esc(diffName(id))}</option>`).join('')}</select></label>`
      : (shownDiff ? `<p class="menu-muted">${t('net.lobby.difficulty')}: ${esc(diffName(shownDiff))}</p>` : '');
    const allReady = st.slots.every((s) => !s.peerId || s.ready);
    const unlinked = st.slots.some((s) => s.peerId && s.peerId !== st.hostId && !s.linked);   // [C7d]
    const mine = st.slots.find((s) => s.peerId === lobby.selfId);
    const linkWarn = st.started ? '' : host && unlinked ? `<p class="menu-warn">${t('net.lobby.unlinkedWarn')}</p>`
      : !host && mine && !mine.linked ? `<p class="menu-warn">${t('net.lobby.myUnlinked')}</p>` : '';
    let action;
    if (st.started) action = `<p class="menu-muted">${t('net.lobby.matchRunning')}</p>`;
    else if (host) {
      const dataOk = d && d.mode === st.mode;   // [C20] a mode change loads its data first
      const sfVote = !!(d && modeLimits(d.balance, st.mode)?.steelfront);   // [C128] Start = open the faction vote
      action = `<button class="menu-btn primary" data-net="start"${dataOk && allReady && !unlinked && !st.vote ? '' : ' disabled'}>${t(sfVote ? 'sf.vote.open' : 'net.lobby.start')}</button>`;
    } else {
      // ready only once the data (and the workshop catalog: own loadout in presence) are there
      const canReady = lobby.ready || (d && (this.catalog || !this.catalogJob));
      action = `<button class="menu-btn primary" data-net="ready"${canReady ? '' : ' disabled'}>${t(lobby.ready ? 'net.lobby.notReadyAction' : 'net.lobby.readyAction')}</button>`;
    }
    const status = !d && !this.dataError ? `<p class="menu-muted">${t('net.lobby.loading')}</p>` : '';
    const dataError = this.dataError ? `<p class="menu-warn">${esc(this.dataError)}</p>` : '';
    const mech = `<p class="menu-muted">${t(this.#myLoadout() ? 'net.lobby.mechWorkshop' : 'net.lobby.mechDefault')}</p>`;
    const visibility = host && !st.started ? this.#visibilityHtml() : '';
    return `
      <h2>${t('net.menu.title')}</h2>
      <p class="row-label">${t('net.menu.code')}</p>
      <p class="net-room-code" data-net-code style="${ROOM_CODE_STYLE}">${esc(st.code)}</p>
      ${mode}
      ${map}
      ${teams}
      ${botsRow}
      ${pilotRow}
      ${defenseRows}
      ${difficulty}
      ${visibility}
      ${mech}
      ${status}${dataError}
      ${linkWarn}
      <div class="menu-actions">
        <button class="menu-btn" data-net="leave">${t('net.lobby.leave')}</button>
        ${action}
      </div>
      ${this.#errorHtml()}`;
  }

  /**
   * [C45] Client back from a match before the host reopened the lobby (lobby.waitingForHost): the room code, the wait and
   * Leave - not the match's last picture (started, old slots). The host's reopened state brings the lobby back.
   */
  #waitHostHtml() {
    return `
      <h2>${t('net.menu.title')}</h2>
      <p class="row-label">${t('net.menu.code')}</p>
      <p class="net-room-code" data-net-code style="${ROOM_CODE_STYLE}">${esc(this.lobby.state.code)}</p>
      <p class="menu-muted" role="status">${t('net.status.waiting')}</p>
      <div class="menu-actions"><button class="menu-btn" data-net="leave">${t('net.lobby.leave')}</button></div>
      ${this.#errorHtml()}`;
  }

  /** [C7d] Link of a player as the host's probe sees it: "42 ms · direct" / "not connected" */
  #linkText(s) {
    if (!s.linked) return t('net.lobby.unlinked');
    const ms = t('net.lobby.link', { ms: s.ping });
    return s.via ? `${ms} · ${t(`net.lobby.via.${s.via}`)}` : ms;
  }

  // ---------------------------------------------------------------- [C7d] link message over the arena

  /** A network driver started (NetArena: net.onDriver): its linkNotice() is shown over the arena while it runs */
  #watchDriver(driver) {
    this.#unwatchDriver(null);
    const box = document.createElement('div');
    box.className = 'net-link-notice p9 sym';   // [C137] RTS look (frame2.css universal frame)
    box.setAttribute('role', 'alert');
    box.style.cssText = NOTICE_STYLE;
    box.style.display = 'none';
    const onClick = (e) => { if (e.target.closest?.('[data-net-link-back]')) driver.giveUp?.(); };
    box.addEventListener('click', onClick);
    document.body.appendChild(box);
    const w = { driver, box, onClick, timer: 0, html: '', runs: -1, polls: 0, seen: new Map() };   // [C26] seen: notice -> first poll
    w.timer = setInterval(() => this.#pollDriver(w), NET_LINK.uiPollMs);
    this.linkWatch = w;
  }

  #pollDriver(w) {
    let n = null;
    try { n = w.driver.linkNotice?.() ?? null; } catch (err) { console.error('[crew] link notice failed', err); }
    const running = w.driver.runs !== w.runs;
    w.runs = w.driver.runs;
    w.polls++;
    if (n) n = { ...n, lines: this.#freshNotices(w, n.lines) };   // [C26]
    // a waiting message (countdown, Back) only while the arena still runs the driver: after the arena ended the match
    // its own card is there and a frozen countdown would mislead; final messages and the host's list stay
    const show = n && n.lines.length > 0 && (running || !n.back);
    const html = show
      ? n.lines.map((l) => `<p style="${NOTICE_LINE_STYLE}">${esc(t(l.key, l.params))}</p>`).join('')
        + (n.back ? `<button class="menu-btn" data-net-link-back>${t('net.link.back')}</button>` : '')
      : '';
    if (html === w.html) return;
    w.html = html;
    w.box.innerHTML = html;
    w.box.style.display = html ? '' : 'none';
  }

  /**
   * [C26] The host's player notices without the stale ones: "X left" only for NET_LINK.leftNoticeMs after it first
   * showed, and no player notice at all once the round is over (they covered the round-over title).
   */
  #freshNotices(w, lines) {
    const over = w.driver.sim?.phase === PHASE.OVER;
    const limit = NET_LINK.leftNoticeMs / NET_LINK.uiPollMs;
    return lines.filter((l) => {
      const player = l.key === LINK_TEXT.playerLeft || l.key === LINK_TEXT.playerLost;
      if (!player) return true;
      if (over) return false;
      if (l.key !== LINK_TEXT.playerLeft) return true;   // a lost link is still a live problem: shown while it lasts
      const id = `${l.key}|${l.params?.name ?? ''}`;
      if (!w.seen.has(id)) w.seen.set(id, w.polls);
      return w.polls - w.seen.get(id) < limit;
    });
  }

  /**
   * [C45] The arena's network driver is gone (NetArena dispose: net.onDriverGone) = the match is over. The host reopens
   * the lobby at once (the clients get the new state whenever the host's menu shows this screen), then the link message goes.
   */
  #driverGone(driver) {
    if (driver?.isHost && this.inMatch && this.lobby?.isHost && !this.lobby.disposed) this.lobby.reopen();
    this.#unwatchDriver(driver);
  }

  /** The driver is gone (#driverGone) or the screen is disposed (driver null = any) */
  #unwatchDriver(driver) {
    const w = this.linkWatch;
    if (!w || (driver && w.driver !== driver)) return;
    clearInterval(w.timer);
    w.box.removeEventListener('click', w.onClick);
    w.box.remove();
    this.linkWatch = null;
  }

  #options(max, value) {
    let out = '';
    for (let n = 1; n <= Math.max(1, max); n++) out += `<option value="${n}"${n === value ? ' selected' : ''}>${n}</option>`;
    return out;
  }
}
