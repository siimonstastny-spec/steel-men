// STEEL MEN: Crew - the arena (blocks C1, C2): ties the simulation (src/sim), the AI (src/ai), the action layer
// (src/input) and the view (src/view) together. Entry point for main.js (interface: docs/blocks/_interface.md):
//
//   mountArena({ container, renderer, settings, keybindings, t, onExit, audio? }) -> Promise<{ dispose(), pause(), debug }>
// RTS models (C2M: enemy mechs, obstacles as map objects) load in the background; sounds (C5) via the shared ArenaAudio.
//
// Mode (block C2): settings.arenaMode = 'targets' | 'duel' (default balance.defaultMode), settings.arenaOptions =
// { enemies?: 1..maxEnemies, difficulty?: 'easy' | 'medium' | 'hard', arena?: id } - resolved by sim/match.js against
// balance.modes; the arena layout is loaded from data/arenas/<id>.json.
// Loop: requestAnimationFrame (graphics FPS cap via the main FrameGate) with a fixed-step accumulator. Per drawn frame:
// input -> local aim prediction -> 0..n simulation ticks (one command each) -> events to view / HUD -> draw with
// interpolation. Pause stops the simulation (Esc, the touch pause button, losing pointer lock, hidden tab).
// Block C4: energy split target (triangle drag / preset keys) and target lock (button, touch tap on an enemy marker)
// go into the command through PlayerController; the freeCursor key releases the pointer without pausing (instruments
// usable with the mouse; a click on the view captures it again). Key defaults for actions missing in the bindings come
// from ARENA_KEY_DEFAULTS.
// Block C6: settings.arenaOptions.balancePatch (workshop loadouts) is merged into the balance before the match is
// resolved; onExit(result) gets the round result (read before dispose).
// Block C7 phase B: `net` = network match from the network screen ({ lobby, start, balance, arenaData }). The loop is
// the same; a driver (NetArena.js) decides where the state comes from: LocalDriver (own sim), HostDriver (HostSession,
// the host player's command per tick, snapshots to the clients), ClientDriver (commands to the host, own mech
// predicted, the rest interpolated into a mirror sim the view reads). A network match never pauses: the pause menu
// only covers the view (input off, the mech stands); a hidden tab keeps it running on a timer. Only the host starts
// the next round; the host leaving ends the match for the clients (net.error.hostLeft).
// Block C9: loading is the start of the cockpit systems (BootSequence + BootView overlay, up before the first byte loads):
// reactor (audio) -> diagnostics (mech models, parts of the loadout) -> sensors (balance, arena) -> targets (map models) ->
// link (network: first snapshot of the host). Until the shutter has opened the match does not run (single player) / the mech
// stands (network) and the input is off. Round end, destruction and Exit power the systems down (shutter closes) first; a new
// round wakes them up again (short start). The start / power-down sounds come from the sequence (onSound -> audio.playBoot).
// Block C19: the armour is the cockpit model's own shutter (view.setShutter) and the cabin lights / screens come on with the steps
// (view.setCockpitPower), both driven by BootView.attachScene; the DOM plates only cover the screen until the first 3D picture.
// Block C39: ... of the real cockpit model with its shutter closed (view.cockpitReady); the world is not drawn behind a closed
// shutter (ArenaView veil) and the HUD / touch layers show only from the opening on (boot.hudVisible, syncHudShown).
// Block C11: the pause card has a Settings button (PauseSettings = the menu's SettingsScreen over the game). Saved settings apply
// at once: controls (shared object), aim assist, legs mode, touch layout, left-handed, keys, volumes, spark density.

import {
  ARENA_SIM, MECH_SHAPE, ARENA_RULES, ARENA_VIEW, ARENA_FX, MECH_VIEW, COCKPIT_FRAME, COCKPIT_CONSOLE,
  CONTROL_LAYOUT, ARENA_INPUT, ARENA_HUD, CONTROLS_DEFAULTS, KEYBINDINGS, ARENA_KEY_DEFAULTS, NET_ARENA, AIM_ASSIST,
  BOOT_STEPS, BOOT_TIMING, BOOT_PHASE, BOOT_VIEW, INGAME_SETTINGS, HUD_LEVELS,
} from '../config.js';
import { loadCockpitData, ownCockpitKey, resolveCockpitStyle } from '../view/cockpit/cockpitStyle.js';   // [C32] cockpit per faction, [C37] per drawn body
import { qualityTier } from '../view/cockpit/screens.js';
import { frameGate, setRegulationActive, effectScale } from '../core/Graphics.js';
import { onSettingsChange, getControls, getProgress, getActivePilot } from '../core/Profile.js';   // [C8/C11] settings applied live; [C9] active loadout names
import { resolveKeybindings, keyLabel } from '../ui/SettingsKeybindings.js';   // [C11] remapped keys while the arena runs; [C60] key label
import { loadLoadoutData } from '../loadout/data.js';   // [C69] catalog for the bots' counter pick
import { setBotLoadoutData } from '../ai/botLoadout.js';   // [C69]
import { hangarDataNow, ensureHangarData } from '../ui/HangarContext.js';   // [C16] ensureHangarData: progression for the pilot bonus
import { partName, savedLoadoutName } from '../ui/HangarFormat.js';
import { sameLoadout } from '../loadout/loadout.js';   // [C67] network tiles: the own saved slot of an accepted loadout
import { BootSequence } from './BootSequence.js';
import { BootView } from '../view/BootView.js';
import { buildDiagnostics, playerLoadout } from './BootDiagnostics.js';
import { PHASE } from '../sim/ArenaSim.js';
import { resolveMatch, RESULT } from '../sim/match.js';
import { DEFENSE_PHASE } from '../sim/defense.js';   // [C26] waves cleared for the round result
import { EV } from '../sim/events.js';   // [C67] own lift ride / respawn
import { reinforcementsLeft, mechShown } from '../sim/reinforce.js';   // [C67] round result; start ride
import { bootOpenDue, liftShutterClosed } from './liftShutter.js';   // [C67] shutter against the own lift ride
import { RespawnScreen, buildRespawnTiles } from '../ui/RespawnScreen.js';   // [C67] team deathmatch respawn screen
import { TDM_VIEW } from '../config.js';   // [C67]
import { loadBotNames, pickBotNames } from '../net/botNames.js';   // [C67] bot call signs "Name [bot]"
import { mergeBalancePatch, withDefaultMechPilot, withPilotMods } from '../loadout/convert.js';
import { pilotSkillState } from '../progression/skills.js';   // [C16] pilot skills -> player mech multipliers
import { LOADOUT_IDS } from '../config/loadout.js';
import { DEG_TO_RAD, angleDiff } from '../sim/math.js';
import { LocalDriver, HostDriver, ClientDriver, prepareNetMatch } from './NetArena.js';
import { InputManager } from '../input/InputManager.js';
import { ArenaView } from '../view/ArenaView.js';
import { modelPartsOfEntry } from '../view/assets/mechModelKey.js';   // [C62] V2 parts of a balance mech entry
import { Hud } from '../view/Hud.js';
import { TouchControlsView } from '../view/TouchControlsView.js';
import { ARENA_CSS } from '../view/arenaStyles.js';
import { ModelLibrary } from '../view/assets/ModelLibrary.js';
import { ArenaAudio } from '../audio/ArenaAudio.js';
import { Announcer } from '../audio/Announcer.js';   // [C59] voice alerts + HUD alert strips / marks
import { PlayerController } from './PlayerController.js';
import { PauseOverlay } from './PauseOverlay.js';
import { PauseSettings } from './PauseSettings.js';
import { isEnabled as testerEnabled, startRecording } from '../tester/TestMode.js';   // [TM2] tester mode: null while the switch is off
import { RECORDER_KIND } from '../tester/Recorder.js';
import { ResultPanel } from '../tester/ResultPanel.js';
import { TESTER_END } from '../config.js';
import { getLanguage } from '../i18n/i18n.js';
import { getRenderSettings } from '../core/Graphics.js';

const ARENA_SPECTATE = ARENA_VIEW.spectate;   // [C20] spectator camera / timing (src/config/arena.js)

const BALANCE_URL = new URL('../../data/balance.json', import.meta.url);
const DEFENSE_URL = new URL('../../data/defense.json', import.meta.url);   // [C24] read by the simulation as balance.defense
const MS = 1000;   // ms per second ([C9] fail-exit timer)

/** A fresh seed per round (outside the simulation, which never touches crypto / Math.random) */
function newSeed() {
  if (globalThis.crypto?.getRandomValues) return globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
  return ARENA_SIM.startSeed;
}

async function loadJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`arena: cannot load ${url} (${res.status})`);
  return res.json();
}

/** Arena layout data/arenas/<id>.json (id already validated by resolveMatch / withDebugArena) */
const arenaUrl = (id) => new URL(`../../data/arenas/${id}.json`, import.meta.url);

/**
 * [C36] Local play only (debug): options.arena may also name one of balance.modes.<mode>.debugArenas - a map kept for
 * tests but not offered (the old Defense arena 'defense': dev/arena.html?mode=defense&arena=defense). Only ids listed
 * in the data pass, so a stored / foreign id still cannot load another file.
 */
function withDebugArena(balance, match, options) {
  const id = options?.arena;
  const list = balance.modes?.[match.mode]?.debugArenas;
  if (typeof id !== 'string' || id === match.arena || !Array.isArray(list) || !list.includes(id)) return match;
  return { ...match, arena: id };
}

/** Simulation rules (config constants handed to the simulation, which imports no config itself) */
export { ARENA_RULES };   // moved to src/config/arena.js (block C4b), kept here for older imports

/** [C16] Skill multipliers of the active pilot ({} without a pilot, without progression data or no spent point) */
const activePilotMods = (progression) => pilotSkillState(progression ?? null, getActivePilot()).mods;

/** [C16] The progression data for the pilot bonus: waits for the hangar data (still loading = no silent loss), null on failure */
const progressionData = async () => (await ensureHangarData().catch(() => null))?.progression ?? null;

/**
 * [C16] Single player: the balance with the workshop patch (missions.js buildSession, built without the pilot) and the active
 * pilot's multipliers on the player mech (LOADOUT_IDS.playerMech), and the match resolved on it. Without a workshop loadout the
 * player plays the data's default mech: a copy of it under LOADOUT_IDS.playerMech carries the bonus (withDefaultMechPilot), so
 * bots with the same default mech get none. Enemies, mission bots and Defense allies never get a bonus.
 */
function withActivePilot(base, settings, progression) {
  const mods = activePilotMods(progression);
  let patch = withPilotMods(settings?.arenaOptions?.balancePatch, LOADOUT_IDS.playerMech, mods);
  // [C67] team deathmatch: the saved loadouts the player may pick at a respawn carry the same pilot bonus
  const choices = settings?.arenaOptions?.playerChoices;
  if (Array.isArray(choices)) for (const id of choices) patch = withPilotMods(patch, id, mods);
  const balance = mergeBalancePatch(base, patch);
  const match = withDebugArena(balance, resolveMatch(balance, settings?.arenaMode, settings?.arenaOptions), settings?.arenaOptions);
  return withDefaultMechPilot(balance, match, LOADOUT_IDS.playerMech, mods);
}

function mergeControls(saved) {
  const c = { ...CONTROLS_DEFAULTS };
  if (saved) for (const k of Object.keys(CONTROLS_DEFAULTS)) if (saved[k] !== undefined) c[k] = saved[k];
  return c;
}

/** Key bindings + the block C4 defaults for actions the bindings do not know yet (ARENA_KEY_DEFAULTS) */
function mergeKeybindings(binds) {
  const out = { ...binds };
  for (const [action, codes] of Object.entries(ARENA_KEY_DEFAULTS)) if (out[action] === undefined) out[action] = codes;
  return out;
}

/**
 * RTS model type (data/models.json mechTypes) per mech index: the mech definition's balance `model` (block C4 loadouts:
 * each enemy mech type has its look), else the arena's enemy spawn `model`, else MECH_VIEW.modelTypes in turn. The local player (cockpit
 * view, not drawn) gets null. Mechs after the player follow arena.enemySpawns in order (sim/world.js).
 */
function mechModelTypes(sim, balance, arenaData) {
  const spawns = Array.isArray(arenaData.enemySpawns) ? arenaData.enemySpawns : [];
  const cycle = MECH_VIEW.modelTypes;
  let enemy = 0;
  return sim.mechs.map((m, i) => {
    if (i === sim.playerIndex) return null;
    const type = balance.mechs?.[m.def.id]?.model ?? spawns[enemy]?.model ?? cycle[enemy % cycle.length];
    enemy++;
    return typeof type === 'string' ? type : null;
  });
}

/**
 * [C67] Shown name of a loadout that came back over the network (the payload drops names): the own saved slot with the same
 * parts gives its name / default "<role> <slot number>" (as the workshop, C66 savedLoadoutName); none = null (tile: role)
 */
function savedSlotName(catalog, loadout) {
  if (!catalog || !loadout) return null;
  const slots = getProgress()?.slots ?? [];
  for (let i = 0; i < slots.length; i++) if (slots[i] && sameLoadout(slots[i], loadout)) return savedLoadoutName(catalog, slots[i], i);
  return null;
}

/** Input of a paused network match: the mech stands, the torso keeps its aim, nothing fires */
const IDLE_ACTIONS = Object.freeze({ moveY: 0, turnX: 0, sprint: false, lockTarget: false,
  service: false, servicePressed: false });   // [C60]

/**
 * @param {{ container: HTMLElement, renderer: import('three').WebGLRenderer, settings: object,
 *           keybindings: object, t: (key: string, params?: object) => string, onExit: (result?: object) => void,
 *           audio?: ArenaAudio, net?: object }} opts
 *   audio = the shared ArenaAudio of main.js (block C5; unlocked there in the Play click). Missing: the arena makes
 *   its own (silent until the browser allows audio) and disposes it.
 *   net = network match (block C7): { lobby, start, balance, arenaData } from NetScreen's onStart; settings.arenaMode /
 *   arenaOptions are then ignored. onExit(result) gets result.net = true (back to the network screen).
 */
export async function mountArena({
  container, renderer, settings, keybindings, t, onExit, audio: sharedAudio = null, net = null,
}) {
  const tr = typeof t === 'function' ? t : (k) => k;

  // DOM: root > [style, input layer, boot overlay, hud, touch outlines, overlay]. [C9] Built first: the cockpit start overlay is on
  // screen while the data loads (the loading steps below report to it).
  const root = document.createElement('div');
  root.className = 'smc-arena';
  const style = document.createElement('style');
  style.textContent = ARENA_CSS;
  root.appendChild(style);
  const inputLayer = document.createElement('div');
  inputLayer.className = 'smc-input';
  root.appendChild(inputLayer);
  container.appendChild(root);

  let audio = null;   // the arena's sounds (the shared ArenaAudio or its own), set below
  const onBootSound = (id) => audio?.playBoot?.(id);   // [C11] sounds of the cockpit start / power-down (BOOT_SOUNDS -> data/sounds.json "boot"); volumes follow the settings
  let boot = new BootSequence({ net: !!net, onSound: onBootSound });
  let bootView = new BootView(root, boot, { t: tr, expectScene: true });   // [C19] dark until the 3D cockpit (its shutter) is drawn
  let booted = false;          // the shutter has opened: the player may act (until then: no match / input)

  let balance, match, arenaData, netSetup = null, driver = null;
  let botNameList = [];   // [C67] data/botNames.json call signs
  let library = null, models = null;
  let cockpitStyle = null;     // [C32] models + glass style of the own faction (data/cockpit.json)
  try {
    // reactor: RTS models (block C2M) start loading in the background, sounds (block C5) come up; one library for all rounds of
    // this arena, disposed after the view
    library = new ModelLibrary();
    audio = sharedAudio ?? new ArenaAudio({ settings });
    audio.reset();
    audio.resume();   // a shared instance may still be paused (the last arena was left from its pause menu)
    audio.unlock();
    boot.done('reactor');

    // sensors: balance + arena layout
    if (net) {
      // network: the data the network screen loaded and checked; every machine resolves the same match
      netSetup = prepareNetMatch(net);
      balance = net.balance;
      arenaData = net.arenaData;
      match = netSetup.match;
    } else {
      // [C6] workshop loadouts; [C16] + the active pilot's skill multipliers on the player mech (enemies / bots: none)
      const [base, progression] = await Promise.all([loadJson(BALANCE_URL), progressionData()]);   // [C16] wait for the data
      ({ balance, match } = withActivePilot(base, settings, progression));   // + the default mech's copy (C16)
      boot.step('sensors', 0.4);
      arenaData = await loadJson(arenaUrl(match.arena));
      if (match.coop) balance = { ...balance, defense: await loadJson(DEFENSE_URL) };   // [C24] Defense: monsters, waves
      boot.step('sensors', 0.8);
    }
    botNameList = await loadBotNames();   // [C67] bot call signs ([] on failure: numbered bots)
    // [C69] counter pick of the bots (role data + balance.ai.counterPick): offline and on the network host (its brains;
    // a client never runs brains). Static data, read by the brains at runtime - no sim rng, no protocol. A failed
    // catalog = no counter pick (bots keep the simulation's random pick).
    const loadoutData = await loadLoadoutData().catch(() => null);
    setBotLoadoutData({ catalog: loadoutData?.catalog ?? null, balance });

    driver = !net ? new LocalDriver({ balance, arenaData, match, seed: newSeed() })
      : netSetup.isHost ? new HostDriver(net, netSetup) : new ClientDriver(net, netSetup, (key) => (key ? endMatch(key) : onHostLost()));
    boot.done('sensors');
    models = { library, arenaId: match.arena, mechTypes: mechModelTypes(driver.sim, balance, arenaData),
      // [C58] model type of the own arms in the cockpit (the drawn body: balance mech `model`, workshop loadouts set it);
      // null = ArenaView picks it by the cockpit faction
      ownType: balance.mechs?.[driver.sim.player.def.id]?.model ?? null,
      // [C62] V2 parts per mech index from the match balance (network: net.balance), the compiled sim def does not carry them
      parts: driver.sim.mechs.map((m) => modelPartsOfEntry(balance.mechs?.[m.def.id])) };
    // [C32 / C37] own cockpit = the body the game draws (cockpitKeyFor): network = the own mech's loadout in the start
    // payload, offline = the active workshop loadout when the match uses it; without a loadout the own mech's model
    // type, then the pilot's faction. Unknown / missing = the data's default entry. Neither call ever rejects.
    const netLoadout = net ? (net.start.mechs.find((m) => m.mech === netSetup.me)?.loadout ?? null) : null;
    const cockpitKey = await ownCockpitKey(net ? netLoadout : playerLoadout(settings, getProgress()), {
      model: balance.mechs?.[driver.sim.player.def.id]?.model ?? null,
      faction: netLoadout?.faction ?? getActivePilot()?.faction ?? null,
    });
    cockpitStyle = resolveCockpitStyle(await loadCockpitData(), cockpitKey);

    // diagnostics / targets: the mech models and the map objects; the game does not wait for them (grey boxes until then), the
    // start sequence does. A model that cannot be loaded only marks its step "degraded" (ModelLibrary.failed).
    const modelsFailed = (...keys) => [...library.failed].some((k) => keys.some((p) => k === p || k.startsWith(`${p}:`)));
    const b = boot;   // the first sequence (a restart makes a new one, which has these steps done already)
    const watch = (job, id, ...keys) => job.then(() => {
      if (modelsFailed(...keys)) b.fail(id, new Error(`models: ${[...library.failed].join(', ')}`)); else b.done(id);
    }).catch((err) => { console.warn('[crew] models not loaded', err); b.fail(id, err); });
    watch(library.loadMechs(), 'diagnostics', 'catalog', 'mech');
    watch(library.loadMapObjects(), 'targets', 'catalog', 'map');
  } catch (err) {
    bootView.dispose();
    boot.dispose();
    driver?.dispose();   // network sessions listen on the lobby's channel
    library?.dispose();
    if (audio && !sharedAudio) audio.dispose();
    root.remove();
    throw err;
  }
  const controls = mergeControls(settings?.controls);
  const hudLevelOf = (v) => (HUD_LEVELS.includes(v) ? v : CONTROLS_DEFAULTS.hudLevel);   // [C32]
  const binds = mergeKeybindings(keybindings || KEYBINDINGS);
  // [C60] label of the service key for the Defense HUD prompt (first bound code; '' = none / touch)
  const serviceKeyOf = (b) => keyLabel(b?.service?.find((c) => !!c) ?? '');
  let serviceKeyText = serviceKeyOf(binds);
  const sim = driver.sim;   // what the view reads (client: the mirror)
  // [C67] team deathmatch: ONE start - the boot holds its shutter (READY), the start ride runs behind it, the shutter
  // opens so that TDM_VIEW.rideVisibleSeconds of the ride are left (frame: bootOpenDue)
  if (sim.reinforce) boot.holdOpening(true);
  const isNet = driver.net;
  const canRestart = !isNet || driver.isHost;

  let paused = false;
  let disposed = false;
  let exiting = false;       // [C9] Exit asked: the systems power down first
  let failTimer = 0;         // [C9] critical start failure after mounting: the fault stays on screen, then the arena exits
  let linkDone = false;      // [C9] the "link" step was reported
  let bootMechTotal = 0;     // [C9] mech model types of the catalog (progress of the diagnostics step)
  let lockLostAt = -Infinity;
  const hudAim = { twist: 0, torsoYaw: 0, markerX: 0, markerY: 0, showHint: false, energy: null };
  const levers = { moveY: 0, turnX: 0, aimX: 0, aimY: 0, fireLeft: false, fireRight: false, center: false };
  let raf = 0;
  let pump = 0;              // network: timer that keeps the match running while the tab is hidden
  let lastStep = 0;          // performance.now() of the last frame / pump that ran the match
  let needsDraw = true;
  let sceneShown = false;     // [C19] the arena has drawn the 3D cockpit once: the boot overlay drops its DOM plates ([C39] only the real, closed cockpit)
  const onSceneChange = () => { needsDraw = true; };   // [C19] the boot sequence moved the 3D shutter / cabin power
  let hudShown = true;        // [C39] HUD / touch layers visible (hidden until the shutter opens: syncHudShown)
  let roundOverShown = false;
  let rec = null;            // [TM2] the tester recorder of the round (null = tester mode off); it only reads the simulation
  let recPanel = null;       // [TM2] the feedback / download panel on the round-over card
  let recToken = 0;          // [TM2] a panel whose game closed after the card was left is dropped
  // [C26] Defense: result of the game whose building fell; [C33] also any other decided round (until the next round starts)
  let decidedResult = null;
  // [C26] results of earlier games of this arena (restarts), passed at exit as result.earlierRounds: Defense games (paid with
  // the last, src/progression/defense.js) and [C33] decided rounds of the other modes (achievements only: XP / credits /
  // missions read the last result alone)
  const earlierRounds = [];
  /** [C26] / [C33] a round being replaced still counts: Defense always (left = paid), other modes once decided */
  const roundCounts = () => !!sim.defense || sim.result !== RESULT.NONE;
  // network client: the host started the next round - keep the old one before the mirror resets (unless the round-over
  // card already kept it as decidedResult)
  if (driver.mirror) {
    driver.mirror.onBeforeReset = () => { closeRecording(TESTER_END.QUIT); if (!decidedResult && roundCounts()) earlierRounds.push(roundResult()); };   // [TM2] the old round's log closes first
  }
  let ended = false;         // network: the match is over for good (host left / ended it): only Exit remains
  let spectateTap = false;   // [C20] a tap while watching: the next mech
  // [C20] spectator banner names, once per mech (no string per frame): pilot names / bots numbered by mech index
  // [C67] bots: a call sign from data/botNames.json picked by the round seed (same on every peer), shown "Name [bot]";
  // rebuilt for every round (refreshMechNames in resetRound). Without the list: numbered as before.
  const mechIsBot = sim.mechs.map((m, i) => (isNet ? netSetup?.bots?.[i] === true : i !== sim.playerIndex && match.mechs[i]?.ai === true));
  const mechNames = sim.mechs.map(() => '');
  function refreshMechNames() {
    const calls = pickBotNames(botNameList, sim.seed, mechIsBot);
    for (let i = 0; i < mechNames.length; i++) {
      mechNames[i] = (isNet && netSetup?.names?.[i]) || (calls[i] ? tr('bot.nameFormat', { name: calls[i] }) : tr('arena.spectate.bot', { n: i }));
    }
  }
  refreshMechNames();
  // [C26] scoreboard row of the player offline: the active pilot's name (fallback "Pilot 1"); network: its lobby name
  const pilotName = getActivePilot()?.name || tr('pilot.defaultName', { n: 1 });

  const controller = new PlayerController(sim.player.def, ARENA_INPUT.maxAimLeadDeg * DEG_TO_RAD, controls.legsMode);
  controller.reset(sim.player);
  controller.setAimAssist(AIM_ASSIST, controls.aimAssist);   // [C8] touch / gamepad only (assistActive per frame)
  hudAim.energy = controller.energy;   // the triangle shows the split target (same object, updated in place)

  /**
   * [C67] Workshop loadout of the mech the player drives now (part names of the diagnostics): team deathmatch = the
   * current loadout choice (offline arenaOptions.choiceLoadouts, network the start payload's accepted ones), else the
   * active workshop loadout offline / the own payload loadout on the network. null = unknown (names stay empty).
   */
  function ownLoadoutNow() {
    const k = sim.reinforce ? sim.reinforce.choice[sim.playerIndex] : 0;
    if (isNet) {
      const own = net?.start?.mechs?.find((m) => m.mech === sim.playerIndex) ?? null;
      return (k > 0 ? own?.loadouts?.[k - 1] : own?.loadout) ?? null;
    }
    if (k > 0) return settings?.arenaOptions?.choiceLoadouts?.[k] ?? null;
    return playerLoadout(settings, getProgress());
  }

  /** [C9] What the diagnostics show: the real parts of the own mech (health from the sim, names from the active workshop loadout) */
  function bootDiagnostics() {
    const data = hangarDataNow();
    return buildDiagnostics(sim, {
      energy: controller.energy,
      loadout: data ? ownLoadoutNow() : null,
      catalog: data?.catalog ?? null,
      partName,
    });
  }
  boot.setDiagnostics(bootDiagnostics());

  /** Energy preset key (balance.energy.presets) -> split target */
  function applyEnergyPreset(name) {
    const pr = sim.world.energy.presets?.[name];
    if (pr) controller.setEnergy(pr.shield, pr.weapons, pr.move);
  }

  /** Touch tap (local px): an enemy marker under the finger is locked with the next command */
  function onTap(x, y) {
    if (paused || sim.phase !== PHASE.PLAYING || !hud) return;
    if (!sim.player.alive) { spectateTap = true; return; }   // [C20] spectator: a tap watches the next mech
    const i = hud.combat.markerAt(x, y, ARENA_HUD.lockTapMarginPx);
    if (i >= 0) controller.requestLock(i);
  }
  let input = null;
  let view = null;
  let hud = null;
  let announcer = null;   // [C59] made with the HUD; reads the same sim events as the sounds (own mech = sim.playerIndex)
  let touchView = null;
  let overlay = null;
  let settingsLayer = null;   // [C11] the Settings screen over the pause card
  let respawn = null;         // [C67] team deathmatch respawn screen (null in other modes)
  let liftShutter = -1;       // [C67] own lift ride: shutter 0 open .. 1 closed set by the ride (-1 = not riding)
  let ownDef = sim.player.def;   // [C67 QA] own loadout the cockpit shows (a respawn in another one rebuilds it)
  try {
    input = new InputManager({
      element: inputLayer, keybindings: binds, controls, inputCfg: ARENA_INPUT, layoutCfg: CONTROL_LAYOUT,
      onPointerLockLost: () => {
        if (paused || !booted || exiting || sim.phase !== PHASE.PLAYING) return;
        lockLostAt = performance.now();
        pause();
      },
      onTouchActive: () => { touchView?.setVisible(true); },
      onTap,
    });
    view = new ArenaView({
      renderer, sim, controls, layout: input.layout, effectScale: effectScale(),
      cfg: { view: ARENA_VIEW, fx: ARENA_FX, frame: COCKPIT_FRAME, console: COCKPIT_CONSOLE, mech: MECH_SHAPE,
        mechView: MECH_VIEW, spectate: ARENA_SPECTATE },
      models,
      cockpit: { style: cockpitStyle, hudLevel: hudLevelOf(controls.hudLevel) },   // [C32]
    });
    // [C67] team deathmatch: model type / V2 parts of any loadout choice by its balance id (a respawn in another loadout)
    if (sim.reinforce) view.mechs.setLoadoutModels((id) => { const t = balance.mechs?.[id]?.model; return typeof t === 'string' ? t : null; },
      (id) => modelPartsOfEntry(balance.mechs?.[id]));
    bootView.attachScene(view, { onChange: onSceneChange });   // [C19] the cockpit model's shutter and cabin lights are the armour now
    hud = new Hud(root, tr, sim, ARENA_HUD, {
      onEnergy: (s, w, m) => { if (!paused && sim.phase === PHASE.PLAYING) controller.setEnergy(s, w, m); },
    });
    hud.onRefit = (fitIn, fit) => view.setRearLayout(fitIn, fit);   // [C65] the rear view frame keeps clear of the HUD
    // [C16] network: "pilot · lv. N" beside the lock ring while locking / locked onto a human's mech (bots: none)
    // [C67] + bots: their call sign "Name [bot]" (offline too)
    applyLockLabels();
    touchView = new TouchControlsView(root, input.touch.view, input.layout, tr);
    touchView.setVisible(input.touchActive);
    if (sim.reinforce) {   // [C67] team deathmatch: loadout tiles while the own reinforcement waits (over the spectator)
      const me = sim.playerIndex;
      // workshop loadouts of the own choices when known: offline the menu's (arenaOptions.choiceLoadouts), network the
      // ones the host accepted (start payload, review S4: exactly the choices, in order; choice 0 = the lobby mech)
      const catalog = hangarDataNow()?.catalog ?? null;
      let loadouts = settings?.arenaOptions?.choiceLoadouts ?? null;
      let names = settings?.arenaOptions?.choiceNames ?? null;
      if (isNet) {
        const own = net?.start?.mechs?.find((m) => m.mech === me) ?? null;
        loadouts = [own?.loadout ?? null, ...(own?.loadouts ?? [])];
        names = loadouts.map((l, k) => (k === 0 ? tr('respawn.active') : savedSlotName(catalog, l)));
      }
      const tiles = buildRespawnTiles({ catalog, balance, defs: sim.reinforce.defs[me], loadouts, names });
      respawn = new RespawnScreen(root, { t: tr, sim, me, tiles, onPick: (k) => { controller.loadoutChoice = k; } });
    }
    syncHudShown();   // [C39] hidden from the start: no HUD before the shutter opens
    applyHudLevel(hudLevelOf(controls.hudLevel));   // [C32] glass HUD + control targets of the light / clear levels
    hud.setLook(controls);   // [C38] HUD size, crosshair shape / colour
    // [C65] rear view (settings.controls.rearView, default off): the frame in the HUD root, in the HUD colour
    view.setRearColor(hud.lookColor);
    view.setRearView(controls.rearView === true, { root: hud.root, t: tr });
    // [C59] announcer: voice through the arena's ArenaAudio, strips / marks on the HUD (options: settings.audio)
    announcer = new Announcer({ audio, onShow: (id, cls, banner) => hud.alerts.show(id, cls, banner) });
    hud.alerts.setSource(announcer);
    hud.alerts.setOptions(settings?.audio);
    overlay = new PauseOverlay(root, tr, ARENA_HUD, {
      onResume: () => resume(),
      onRestart: () => restart(),
      onExit: () => exitArena(),
      onSettings: () => openSettings(),   // [C11]
    });
    overlay.root.style.zIndex = String(BOOT_VIEW.overlayZIndex);   // [C9] the cards stay usable above the shutter (round over after a shutdown)
    settingsLayer = new PauseSettings(root, {   // [C11] Back / Esc: the pause card is in front again
      onClose: () => {
        lockLostAt = performance.now();   // the Esc that closed the screen also reaches the pause key: debounced like a pointer lock loss
        overlay.focusSettings();
        needsDraw = true;
      },
    });
    input.setEnabled(false);   // [C9] until the shutter has opened (onBooted)
    root.classList.toggle('smc-mirror', controls.leftHanded === true);   // HUD panel moves away from the mirrored buttons
    resize();
  } catch (err) {
    // a half-built arena must not leave listeners (window / document) or layers behind
    for (const part of [respawn, settingsLayer, overlay, touchView, hud, announcer, view, input, bootView, boot, library, driver]) {   // [C59] announcer, [C67] respawn
      try { part?.dispose(); } catch (e) { console.error('[crew] arena cleanup failed', e); }
    }
    if (sharedAudio) audio.reset(); else audio.dispose();
    root.remove();
    throw err;
  }

  // ---------------------------------------------------------------- size
  function resize() {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    input.resize(w, h);
    hud.resize(w, h, input);   // [C46] DOM HUD scaled by the view, panels / glass sides clear of each other (no smc-narrow)
    view.resize(w, h);
    touchView.resize();
    needsDraw = true;
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);

  // [C8, C11] settings saved while the arena runs (the Settings screen over the pause card): they apply at once.
  // The `controls` object is shared with the input sources and the view, so changing it in place reaches them all (mouse /
  // touch / gyro sensitivity, invert, walk bob, gyro mode); aim assist and legs mode live in the controller; the touch layout
  // is recomputed; keys are rebuilt in the keyboard source; volumes follow in main.js (shared audio) or here (own audio).
  function applyControls(next) {
    let layoutChanged = false;
    for (const k of Object.keys(CONTROLS_DEFAULTS)) {
      if (controls[k] === next[k]) continue;
      controls[k] = next[k];
      if (k === 'aimAssist') controller.setAimAssist(AIM_ASSIST, next[k]);
      else if (k === 'legsMode') controller.setLegsMode(next[k]);
      else if (k === 'hudLevel') applyHudLevel(hudLevelOf(next[k]));   // [C32] at once, no new arena
      else if (k === 'rearView') view.setRearView(next[k] === true);   // [C65] at once (also paused: needsDraw below)
      else if (INGAME_SETTINGS.layoutKeys.includes(k)) layoutChanged = true;
    }
    hud.setLook(controls);   // [C38] HUD size, crosshair shape / colour at once (the HUD compares, touches only changes)
    view.setRearColor(hud.lookColor);   // [C65] the rear view frame follows the crosshair colour
    if (!layoutChanged) return;
    root.classList.toggle('smc-mirror', controls.leftHanded === true);   // HUD panel moves away from the mirrored buttons
    resize();   // touch layout (scale, left-handed, fire buttons) + the view
  }

  /**
   * [C32] HUD level to the view (helmet parts, mask console), the HUD (glass instruments) and the touch overlay (control
   * targets). Loaded models stay, so switching back and forth downloads nothing; glass layers are disposed on switch.
   */
  function applyHudLevel(level) {
    const tier = qualityTier(effectScale());
    view.setHudLevel(level);
    hud.setHudLevel(level, cockpitStyle.glass);
    view.setRearColor(hud.lookColor);   // [C65] 'cockpit' colour = the glass glow of the level's cockpit
    touchView.setHudLevel(level, { sim, glass: cockpitStyle.glass, tier });
    needsDraw = true;
  }

  /** Remapped keys (src/input is not part of block C11): the keyboard source's code map is rebuilt here; a KeyboardMouseSource
   *  with its own setKeybindings() (proposal in docs/notes/c11-pause-settings.md) takes over */
  function applyKeybindings(next) {
    serviceKeyText = serviceKeyOf(next);   // [C60]
    const km = input.keyboardMouse;
    if (typeof km.setKeybindings === 'function') { km.setKeybindings(next); return; }
    km.releaseAll();
    km.codeActions.clear();
    for (const [action, codes] of Object.entries(next)) {
      if (!(action in km.held)) continue;   // the source knows only the actions of the arena
      for (const code of codes || []) {
        if (!code) continue;
        const list = km.codeActions.get(code);
        if (list) list.push(action); else km.codeActions.set(code, [action]);
      }
    }
  }

  /** Effect density: the spark count follows at once (EffectsView.sparkScale; its buffers keep the size of the arena start, so a
   *  higher density than at the start is capped). The rest of the effect density applies to the next arena (hint in the screen). */
  function applyEffectScale() {
    const fx = view.effects;
    if (fx && typeof fx.sparkScale === 'number') fx.sparkScale = effectScale();   // Graphics.js has already taken the new value (it listens first)
  }

  const offSettings = onSettingsChange((s, patch) => {
    if (disposed || !s) return;
    applyControls(mergeControls(getControls(s)));
    if (patch?.keybindings !== undefined) applyKeybindings(mergeKeybindings(resolveKeybindings(s.keybindings)));
    if (s.audio && !sharedAudio) audio.setVolumes(s.audio);
    if (s.audio) hud.alerts.setOptions(s.audio);   // [C59] alert strips / vignette (voice + alerts volume: setVolumes)
    applyEffectScale();
    needsDraw = true;
  });

  // ---------------------------------------------------------------- pause / round
  function pause() {
    if (paused || disposed || ended || !booted || exiting) return;
    paused = true;
    rec?.pause();   // [TM2]
    input.setEnabled(false);
    input.exitPointerLock();
    setRegulationActive(false);
    overlay.showPause({ canRestart, ...(sim.defense ? { scoreboard: scoreboard(), defense: defenseInfo() } : null) });   // [C26]
    if (!isNet) audio.pause();   // network: the match goes on, so do its sounds
    needsDraw = true;
  }

  /** [C11] Pause card -> Settings button: the Settings screen opens over the pause card (the game stays paused / covered) */
  function openSettings() {
    if (!paused || disposed || ended || exiting || settingsLayer.visible) return;
    settingsLayer.show();
  }

  function resume() {
    if (!paused || disposed || ended || sim.phase !== PHASE.PLAYING || settingsLayer.visible) return;
    paused = false;
    rec?.resume();   // [TM2]
    overlay.hide();
    audio.resume();               // in a click / key handler: the browser lets the suspended context start
    input.setEnabled(true);
    input.requestPointerLock();   // called from a click / key handler: allowed as a user gesture (may still be refused)
    frameGate.reset();
    driver.resync();
  }

  /** View, HUD, controller and sounds back to the round start (a new round of the own or the host's simulation) */
  /** [C16] lock labels: humans "pilot · lv. N" (network), [C67] bots their call sign */
  function applyLockLabels() {
    hud.setLockLabels(sim.mechs.map((m, i) => {
      const p = isNet ? netSetup?.pilots?.[i] : null;
      if (p) return tr('net.lobby.pilot', { name: p.name, level: p.level });
      return mechIsBot[i] ? mechNames[i] : '';
    }));
  }

  function resetRound() {
    refreshMechNames();   // [C67] the new round's seed picks new call signs
    applyLockLabels();
    if (decidedResult) { earlierRounds.push(decidedResult); decidedResult = null; }   // [C26] paid at exit, [C33] achievements
    controller.reset(sim.player);
    view.reset();
    hud.reset();
    respawn?.reset();    // [C67]
    liftShutter = -1;    // [C67] the boot sequence owns the shutter now
    announcer.reset();   // [C59] queue, cooldowns, rule state of the old round
    announcer.setLive(false);   // [C59] no "Engage." behind the shutter (on again in onBooted)
    audio.reset();
    audio.resume();
    audio.unlock();
    settingsLayer.close();   // [C11]
    overlay.hide();
    roundOverShown = false;
    paused = false;
    startBoot();                  // [C9] the systems wake up again (short); the input comes on when the shutter has opened
    input.requestPointerLock();   // fails outside a user gesture (a client's new round): the hint asks for a click
    frameGate.reset();
    beginRecording();             // [TM2] the new round is a new game log (the old one was closed before the reset)
  }

  // ---------------------------------------------------------------- [TM2] tester mode (src/tester/)
  /** Starts the recorder of the round that begins now (null with tester mode off) */
  function beginRecording() {
    recPanel?.dispose();
    recPanel = null;
    recToken++;
    closeRecording(TESTER_END.QUIT);   // a log still open (should not be)
    if (!testerEnabled()) { rec = null; return; }   // switch off: nothing else is done (no clone, no context)
    const me = sim.playerIndex;
    const name = isNet ? (mechNames[me] || pilotName) : pilotName;
    let loadouts = null;
    try {
      loadouts = isNet ? net.start.mechs.map((m) => m.loadout ?? null) : (playerLoadout(settings, getProgress()) ?? null);
      loadouts = loadouts ? JSON.parse(JSON.stringify(loadouts)) : null;
    } catch { loadouts = null; }
    rec = startRecording({
      kind: !isNet ? RECORDER_KIND.SOLO : driver.isHost ? RECORDER_KIND.HOST : RECORDER_KIND.CLIENT,
      sim, driver, balance, arenaData, names: isNet ? netSetup.names : [pilotName], bots: isNet ? netSetup.bots : null,
      player: { name, locale: getLanguage(), faction: getActivePilot()?.faction ?? null },
      controls, loadouts,
      deviceOf: () => (input.touchActive ? 1 : input.gamepadActive() ? 2 : 0),
      env: { ua: navigator.userAgent, screen: [window.screen.width, window.screen.height], dpr: window.devicePixelRatio },
      graphics: { quality: settings?.graphics?.quality ?? null, ...getRenderSettings() },
    });
  }

  /** Closes the recorder's game; resolves to its handle (or null). Reads the simulation at once (before any dispose). */
  function closeRecording(reason) {
    if (!rec) return null;
    const r = rec;
    rec = null;
    return r.end(reason, sim).then((h) => { r.dispose(); return h; });
  }

  // ---------------------------------------------------------------- [C9] cockpit start / power-down
  /**
   * [C39] HUD (DOM HUD with the glass HUD) and touch layer (controls, control targets) only from the moment the shutter
   * starts to open until it starts to close (boot.hudVisible); opacity, so layouts and sizes stay measured. Per frame:
   * writes only on change.
   */
  function syncHudShown() {
    const on = boot.hudVisible;
    if (on === hudShown) return;
    hudShown = on;
    const v = on ? '' : '0';
    hud.root.style.opacity = v;
    touchView.root.style.opacity = v;
  }

  /** The shutter has opened: the player may act */
  function onBooted() {
    booted = true;
    announcer.setLive(true);   // [C59] roundStart may be said now (the network sim ticks during the boot)
    input.setEnabled(true);
    input.requestPointerLock();
    frameGate.reset();
    driver.resync();
    needsDraw = true;
  }

  /** A critical step failed after mounting (the network link): the fault stays on the overlay, then the arena exits */
  function onBootFailed(err) {
    console.error('[crew] cockpit start failed', err);
    input.setEnabled(false);
    input.exitPointerLock();
    failTimer = setTimeout(() => { failTimer = 0; if (!disposed) onExit?.(); }, BOOT_TIMING.failExitSeconds * MS);
  }

  /** Follows one start sequence: onBooted when its shutter has opened, onBootFailed after a critical failure */
  function watchBoot(seq) {
    seq.finish().then((ok) => { if (ok && seq === boot && !disposed) onBooted(); },
      (err) => { if (seq === boot && !disposed) onBootFailed(err); });
  }

  /** A new round after a power-down: a fresh, short start (everything is loaded already) */
  function startBoot() {
    booted = false;
    input.setEnabled(false);
    bootView.dispose();
    boot.dispose();
    boot = new BootSequence({ net: isNet, timing: { ...BOOT_TIMING, minSeconds: BOOT_TIMING.restartMinSeconds }, onSound: onBootSound });
    for (const s of BOOT_STEPS) boot.done(s.id);
    boot.setDiagnostics(bootDiagnostics());
    if (sim.reinforce) boot.holdOpening(true);   // [C67] the new round's start ride behind the closed shutter
    bootView = new BootView(root, boot, { t: tr, expectScene: true });
    bootView.attachScene(view, { onChange: onSceneChange, drawn: sceneShown });   // [C19]
    watchBoot(boot);
    needsDraw = true;
  }

  /** Exit: single player / host power the systems down first (the shutter closes), then onExit(result of the round) */
  function exitArena() {
    if (disposed || exiting) return;
    closeRecording(TESTER_END.QUIT);   // [TM2] a round left before its end (a finished one is closed already)
    const result = roundResult();   // read before the shutdown (dispose comes after onExit)
    if (earlierRounds.length > 0) result.earlierRounds = earlierRounds.slice();   // [C26] restarted games ([C33] every mode)
    if (boot.phase !== BOOT_PHASE.OPEN) { onExit?.(result); return; }   // still starting / already powered down: leave at once
    exiting = true;
    liftShutter = -1;        // [C67] the power-down owns the shutter (a ride's opening must not fight it)
    settingsLayer.close();   // [C11]
    overlay.hide();
    input.setEnabled(false);
    input.exitPointerLock();
    setRegulationActive(false);
    if (paused) audio.resume();   // [C11] Exit from the pause card (a click: the browser lets the sound start): the power-down is heard
    boot.shutdown('exit').then(() => { if (!disposed) onExit?.(result); });
  }

  /** Restart (pause menu / round over): single player = new round; host = next round for everyone */
  function restart() {
    if (disposed || ended || !canRestart) return;
    // [C26] Defense restarted mid-game = left: still paid; [C33] a decided round before its round-over card: achievements
    if (!decidedResult && roundCounts()) earlierRounds.push(roundResult());
    closeRecording(TESTER_END.QUIT);   // [TM2] before the reset: the log ends with the round being left
    driver.restart(newSeed());
    resetRound();
  }

  /** Round stats for onExit (block C6; read before dispose). result: RESULT of the own side; net = back to the lobby */
  function roundResult() {
    const s = sim.stats;
    const me = sim.player;
    let teamSize = 0;   // [C33] the own team incl. the player (free for all: 1)
    for (let i = 0; i < sim.mechs.length; i++) if (sim.mechs[i].team === me.team) teamSize++;
    // [C33] own parts destroyed: the simulation counts them (single player, host); a network client's mirror copies the
    // host's count from the snapshot (protocol v10)
    const partsLost = Number.isFinite(s.partsLost) ? s.partsLost : 0;
    return {
      result: sim.result, mode: match.mode, seconds: sim.roundSeconds(), net: isNet,
      // [C33] achievements: people in the match incl. the player (offline 1; network: the lobby's non-bot mechs), the match
      // format (teams | ffa | coop), mechs in the round, the own team's size
      humans: isNet && Array.isArray(netSetup?.bots) ? netSetup.bots.filter((bot) => !bot).length : 1,
      format: match.format ?? null, mechCount: sim.mechs.length, teamSize,
      // [C15] XP multiplier: the match's AI level (null = network game -> progression defaultDifficulty);
      // [C26] Defense: the lobby's / menu's difficulty also over the network (it is the monsters' level)
      difficulty: isNet && !match.coop ? null : match.difficulty,
      // kills = mechs + targets (missions.js goal / reward, as before C15); the rest: pilot XP (src/progression)
      stats: { kills: s.kills + (s.targetsDestroyed ?? 0), partsDestroyed: s.partsDestroyed, damageDealt: s.damageDealt, damageTaken: s.damageTaken,
        shots: s.shots, hits: s.hits, mechKills: s.kills, targetsDestroyed: s.targetsDestroyed ?? 0,
        partsLegs: s.partsLegs ?? 0, partsTorso: s.partsTorso ?? 0, partsArm: s.partsArm ?? 0,
        partsLost },   // [C33]
      ...(sim.defense ? { defense: defenseResult() } : null),   // [C26] Defense rewards / summary (src/progression/defense.js)
      ...(sim.reinforce ? { tdm: { ...tdmInfo(), deaths: sim.player.stats.deaths ?? 0 } } : null),   // [C67]
    };
  }

  /**
   * [C26] The Defense part of the round result: wave reached / cleared, the own mech's kills (by monster type id), bosses,
   * monster XP / credits of its kills, damage to monsters, deaths, + data/defense.json rewards (wave bonus).
   */
  function defenseResult() {
    const d = sim.defense, s = sim.stats;
    const types = sim.world.defense.types;
    const killsByType = {};
    const byType = s.monsterKillsByType;
    if (byType) for (let i = 0; i < byType.length && i < types.length; i++) if (byType[i] > 0) killsByType[types[i].id] = byType[i];
    return {
      wave: d.wave,
      wavesCleared: Math.max(0, d.phase === DEFENSE_PHASE.BREAK ? d.wave : d.wave - 1),
      kills: s.monsterKills ?? 0, bossKills: s.bossKills ?? 0, killsByType,
      monsterXp: s.monsterXp ?? 0, monsterCredits: s.monsterCredits ?? 0,
      damage: Math.round(s.monsterDamage ?? 0), deaths: s.deaths ?? 0,
      meleeKills: s.monsterKillsMelee ?? 0,   // [C33] kills with a melee weapon (a network client: from the snapshot, v10)
      rewards: balance.defense?.rewards ?? null,
    };
  }

  /** Network round over: one row per mech (name or bot, team, kills, damage dealt, alive); [C26] Defense: monster numbers */
  function scoreboard() {
    const rows = [];
    for (let i = 0; i < sim.mechs.length; i++) {
      const m = sim.mechs[i];
      // [C21] bots numbered as the spectator shows them ("Bot 3"); [C26] the player's row: "Pilot 1 (ty)"
      const name = i === sim.playerIndex ? `${isNet ? mechNames[i] : pilotName} ${tr('net.lobby.you')}` : mechNames[i];
      rows.push({ name, team: m.team, kills: m.stats.kills, damage: m.stats.damageDealt, alive: m.alive,
        me: i === sim.playerIndex,
        killer: m.alive ? -1 : m.killer,   // [C20] row index of who destroyed this mech (-1 = standing / unknown)
        winner: i === sim.winnerMech,      // [C20] free for all: the last mech standing
        monsterKills: m.stats.monsterKills ?? 0, monsterDamage: Math.round(m.stats.monsterDamage ?? 0),   // [C26]
        // [C67] statistics table: deaths (a round without respawn: the wreck = 1), parts destroyed, accuracy
        deaths: sim.defense || sim.reinforce ? (m.stats.deaths ?? 0) : (m.alive ? 0 : 1),
        parts: m.stats.partsDestroyed ?? 0, shots: m.stats.shots ?? 0, hits: m.stats.hits ?? 0 });
    }
    return rows;
  }

  /** [C26] Defense scoreboard info for the pause / round-over card: { wave } (null outside Defense) */
  function defenseInfo() { return sim.defense ? { wave: sim.defense.wave } : null; }

  /** [C67] Team deathmatch info for the round-over card / result: reinforcements left per team (null outside TDM) */
  function tdmInfo() {
    if (!sim.reinforce) return null;
    const left = [];
    for (let team = 0; team < sim.reinforce.teams; team++) left.push(reinforcementsLeft(sim, team));
    return { left, start: match.tdm?.reinforcements ?? 0, team: sim.player.team };
  }

  function showRoundOver() {
    roundOverShown = true;
    paused = false;
    liftShutter = -1;        // [C67] the power-down owns the shutter (a ride's opening must not fight it)
    settingsLayer.close();   // [C11] a network round can end while the player is in Settings
    input.setEnabled(false);
    input.exitPointerLock();
    setRegulationActive(false);
    // [C9] the systems power down first (destroyed: alarm), the result card comes when the shutter is closed
    const seq = boot;
    const recDone = closeRecording(TESTER_END.FINISHED);   // [TM2] the round is decided: its log closes now, the panel follows
    const token = ++recToken;
    // [C26] the building fell: these rewards are due even after a restart; [C33] any decided round counts for achievements
    if (roundCounts()) decidedResult = roundResult();
    seq.shutdown(sim.player.alive ? 'roundEnd' : 'destroyed').then(() => {
      if (disposed || seq !== boot || !roundOverShown || exiting) return;   // a new round / exit came first
      if (sim.defense) {   // [C26] Defense (single player and network): defenders' scoreboard + the wave reached
        overlay.showRoundOver(sim, { canRestart, note: canRestart ? '' : tr('net.over.waitHost'), scoreboard: scoreboard(),
          defense: defenseInfo() });
      } else if (sim.reinforce) {   // [C67] team deathmatch: per team reinforcements left + kills / deaths per pilot
        overlay.showRoundOver(sim, { canRestart, note: canRestart || !isNet ? '' : tr('net.over.waitHost'), scoreboard: scoreboard(),
          // QA C67: a lost round is the team's (time up / out of reinforcements), not "mech destroyed"
          tdm: tdmInfo(), loseKey: sim.timedOut ? 'tdm.over.timeLose' : 'tdm.over.lose' });
      } else if (!isNet && sim.mechs.length > 1 && match.teamMatch) {   // [C67] statistics table offline too (Elimination, FFA)
        overlay.showRoundOver(sim, { canRestart, scoreboard: scoreboard() });
      } else if (!isNet) overlay.showRoundOver(sim);
      else overlay.showRoundOver(sim, { canRestart, note: canRestart ? '' : tr('net.over.waitHost'), scoreboard: scoreboard(),
        loseKey: 'net.over.lose' });
      // [TM2] feedback / download panel (only with tester mode on: recDone exists)
      recDone?.then((h) => {
        if (!h || disposed || token !== recToken || !roundOverShown || !overlay.visible) return;
        recPanel?.dispose();
        recPanel = new ResultPanel(overlay.stats, h, tr);
        needsDraw = true;
      });
      needsDraw = true;
    });
  }

  /** Network client: the match is over for good (host gone or back in the lobby) */
  function endMatch(key) {
    if (ended || disposed) return;
    ended = true;
    closeRecording(TESTER_END.QUIT);   // [TM2]
    paused = false;
    settingsLayer.close();   // [C11]
    input.setEnabled(false);
    input.exitPointerLock();
    setRegulationActive(false);
    if (!booted) boot.fail('link', new Error(tr(key)));   // [C9] lost while the systems were still starting: the fault shows on the overlay
    overlay.showMessage(tr(key));
    needsDraw = true;
  }

  function onHostLost() { announcer.announce('playerDisconnected'); endMatch('net.error.hostLeft'); }   // [C59] voice

  // network client: the host went back to the lobby (state.started false) or the lobby lost the host
  const lobbyUnsubs = [];
  if (isNet && !driver.isHost) {
    lobbyUnsubs.push(net.lobby.on('state', (st) => { if (st && !st.started) endMatch('net.over.ended'); }));
    lobbyUnsubs.push(net.lobby.on('error', (key) => { if (key === 'net.error.hostLeft') onHostLost(); }));
  }
  // [C59] a pilot left / came back during the match (host and clients: humans in the lobby slots)
  if (isNet) {
    const humans = (st) => (Array.isArray(st?.slots) ? st.slots.reduce((n, s) => n + (s.peerId ? 1 : 0), 0) : -1);
    let lastHumans = humans(net.lobby.state);
    lobbyUnsubs.push(net.lobby.on('state', (st) => {
      const n = humans(st);
      if (n < 0) return;
      if (lastHumans >= 0 && n !== lastHumans && st.started !== false) announcer.announce(n < lastHumans ? 'playerLeft' : 'playerJoined');
      lastHumans = n;
    }));
  }

  // single player pauses in a hidden tab; a network match keeps running on a timer (no animation frames there)
  function onVisibility() {
    if (!document.hidden) {
      // visible again: the pump already ran the hidden time; the first frame must not simulate it a second time
      if (pump) { clearInterval(pump); pump = 0; }
      if (isNet) frameGate.reset();
      return;
    }
    if (!isNet) { if (sim.phase === PHASE.PLAYING) pause(); return; }
    if (!pump) pump = setInterval(pumpHidden, NET_ARENA.hiddenPumpMs);
  }
  document.addEventListener('visibilitychange', onVisibility);

  // ---------------------------------------------------------------- loop
  function processEvents() {
    const ev = sim.events;
    for (let i = 0; i < ev.count; i++) {
      const e = ev.list[i];
      view.onEvent(e);
      hud.onEvent(e);
      // [C67] own lift ride: the cockpit faces the bay with the picked loadout (its def), the shutter closes for the ride
      // (the round's start ride: the boot sequence still holds its shutter - no second closing / opening)
      if (e.type === EV.LIFT_START && e.a === sim.playerIndex) { controller.reset(sim.player); if (booted && !roundOverShown && !exiting) liftShutter = 1; }
    }
  }

  // command of one tick (bound once: no closure per frame)
  function fillFromInput(c) {
    controller.fillCommand(c, input.actions, input.fireLeftForTick(), input.fireRightForTick(), input.lockPressedForTick());
    input.consumeTick();
    rec?.command(c);   // [TM2] the command exactly as the simulation gets it (single player / client)
  }
  function fillIdle(c) { controller.fillCommand(c, IDLE_ACTIONS, false, false, false); rec?.command(c); }
  function onTick() {
    rec?.tick(sim);   // [TM2] read-only: events, samples, track, checkpoints
    processEvents();
    audio.onTick(sim);   // reads sim.events, which the next step clears
    announcer.onTick(sim);   // [C59] alerts of this tick (own mech / round); network client: the mirrored events
  }

  /** Hidden tab, network match: run the ticks without drawing (the host keeps serving its clients) */
  function pumpHidden() {
    if (disposed || !document.hidden) { clearInterval(pump); pump = 0; return; }
    const now = performance.now();
    const dt = Math.min((now - lastStep) / 1000, NET_ARENA.hiddenMaxTicks * sim.dt);
    lastStep = now;
    if (dt <= 0 || ended) return;
    driver.begin(dt);
    driver.run(fillIdle, onTick, NET_ARENA.hiddenMaxTicks);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!frameGate.shouldRender(now)) return;
    const dt = Math.min(frameGate.dt, ARENA_SIM.maxFrameSeconds);
    lastStep = performance.now();
    input.update(dt);
    const a = input.actions;

    if (!booted) {
      // [C9] the systems are starting: report the real progress of what is still loading
      if (!linkDone && driver.linked) { linkDone = true; boot.done('link'); }
      if (bootMechTotal === 0) bootMechTotal = library.mechTypeIds().length;   // once: the catalog is known (no array per frame)
      // [C62] <= 1: the own arms' key may be requested after the total was taken
      if (bootMechTotal > 0) boot.step('diagnostics', Math.min(1, library.mechTypes.size / bootMechTotal));
      if (boot.phase === BOOT_PHASE.READY || boot.phase === BOOT_PHASE.OPENING) needsDraw = true;   // the cockpit lives behind the opening shutter
      // [C67] start ride: release the held shutter so its opening ends with rideVisibleSeconds of the ride left
      if (boot.holding && bootOpenDue(sim.player.arriving, mechShown(sim, sim.playerIndex), TDM_VIEW.rideVisibleSeconds, boot.openSeconds)) {
        boot.holdOpening(false);
      }
      // [C67] behind the held shutter the respawn screen offers the loadout for the start ride (startDelay): its input on
      // (steering stays off until the shutter has opened)
      if (boot.holding && respawn && !input.enabled) input.setEnabled(true);
    }
    respawn?.setOverBoot(!booted);   // [C67] round start: the tiles above the boot view
    if (!booted && !sceneShown && view.cockpitReady) needsDraw = true;   // [C39] the cockpit model came in: draw it (closed) so the darkness can go

    // [C11] while the Settings screen is open the pause key / button belongs to it (Esc = Back, see PauseSettings)
    if (booted && a.pause && !settingsLayer.visible && sim.phase === PHASE.PLAYING && !ended && !exiting
      && now - lockLostAt > ARENA_INPUT.pauseDebounceMs) {
      if (!paused) pause();
      // PC: Esc in the pause only focuses Continue - resuming needs a click (pointer lock wants a user activation)
      else if (input.pauseFromKeyboard) overlay.focusDefault();
      else resume();   // touch / gamepad pause button
    }

    // single player runs only while playing and not paused; a network match always runs (snapshots, round end)
    // [C9] until the shutter has opened (and while powering down for Exit) a single player match stands still and the mech
    // of a network match idles (the match goes on)
    // [C67] team deathmatch: the single player match already runs while the boot is up and holds its shutter (the start
    // ride behind it) - only steering waits for the opened shutter
    const live = booted || (!!sim.reinforce && (boot.phase === BOOT_PHASE.READY || boot.phase === BOOT_PHASE.OPENING));
    const running = isNet ? !ended : !paused && live && !exiting && sim.phase === PHASE.PLAYING;
    if (running) {
      const steering = !paused && booted && !exiting && sim.phase === PHASE.PLAYING;
      setRegulationActive(steering);
      if (steering && a.energyPreset !== null) applyEnergyPreset(a.energyPreset);
      const prevYaw = controller.torsoYaw;
      const prevPitch = controller.pitch;
      const ahead = driver.begin(dt);
      controller.predictLegs(sim.player, a, ahead);
      // [C8] aim assist for touch and gamepad, never while the mouse is captured (pointer lock): the mouse aims by itself
      controller.assistActive = !input.isPointerLocked() && (input.touchActive || input.gamepadActive());
      if (steering && sim.player.alive) controller.update(dt, a, sim);   // a wreck no longer turns its torso
      else controller.clearAssist();
      if (sim.player.arriving > 0) controller.faceMech(sim.player);   // [C67] lift ride: straight along the shaft's yaw
      // [C20] spectator: the fire / lock buttons (keys via KEYBINDINGS, touch buttons, gamepad) or a tap switch the
      // watched mech; a wreck's command does nothing, so the presses are taken here (not counted twice next frame)
      let spectateDir = 0;
      // [C67] the respawn screen takes the presses while the own reinforcement waits (tiles: previous / next / confirm)
      // (also behind the held start shutter: the start ride's loadout, see the boot hold above)
      // QA v47: the screen follows the state every running frame (it hides on arrival at once); presses only when picking
      // is allowed. Not riding / not waiting any more = the usual HUD hint asks for the click (pointer lock).
      const canPick = steering || (!booted && live && !paused);
      const picking = respawn ? respawn.update(dt, canPick ? a : null) && canPick : false;
      if (picking) {
        if (a.fireLeftPressed || a.fireRightPressed || a.lockPressed) input.consumeTick();
      } else if (steering && !sim.player.alive) {
        spectateDir = a.fireRightPressed || a.lockPressed || spectateTap ? 1 : a.fireLeftPressed ? -1 : 0;
        if (spectateDir !== 0) input.consumeTick();
      }
      spectateTap = false;
      const runT0 = rec ? performance.now() : 0;   // [TM2]
      const after = driver.run(steering ? fillFromInput : fillIdle, onTick);
      if (rec) rec.frame(frameGate.dt, performance.now() - runT0);   // [TM2] real frame time (dt above is capped for the simulation) + cost of the simulation part
      if (driver.takeNewRound?.()) resetRound();   // network client: the host started the next round
      controller.predictLegs(sim.player, a, after);   // legs at the present again, after the ticks
      respawn?.update(0, null);   // [C67] this frame's ticks may have ended the ride: hidden at once (no presses taken)
      if (sim.phase !== PHASE.PLAYING && !roundOverShown) showRoundOver();
      // [C20] watched mech (-1 = own cockpit: alive, still on the own wreck, round over - the shutter closes there)
      const watch = sim.phase === PHASE.PLAYING ? controller.updateSpectate(sim, dt, spectateDir, ARENA_SPECTATE) : -1;
      view.setSpectate(watch);
      hud.setSpectate(watch >= 0 ? mechNames[watch] : null);
      // [C67 QA] own mech back in another loadout (offline at once, a network client with the snapshot that applies it):
      // weapon labels, console, glass HUD and the own cockpit arms follow it. Rare (a respawn).
      if (sim.player.def !== ownDef) {
        ownDef = sim.player.def;
        hud.refreshLoadout();
        view.refreshOwnLoadout();
        boot.setDiagnostics(bootDiagnostics());   // the systems panel of the shutdown / next boot shows the new parts
      }
      if (liftShutter >= 0) {   // [C67] own respawn ride: closed, open with TDM_VIEW.rideVisibleSeconds of it left
        const ride = sim.player.arriving ?? 0;
        liftShutter = liftShutterClosed(ride, TDM_VIEW.rideVisibleSeconds, TDM_VIEW.shutterOpenSeconds);
        view.setShutter(liftShutter);
        if (liftShutter <= 0) liftShutter = -1;
      }

      // console levers follow the input (weapon stick = torso motion as a share of the max rate)
      const m = sim.player.def;
      levers.moveY = a.moveY;
      levers.turnX = a.turnX;
      levers.aimX = dt > 0 ? -angleDiff(prevYaw, controller.torsoYaw) / (m.twistRate * dt) : 0;
      levers.aimY = dt > 0 ? (controller.pitch - prevPitch) / (m.pitchRate * dt) : 0;
      levers.fireLeft = a.fireLeft;
      levers.fireRight = a.fireRight;
      levers.center = input.touch.view.center;

      hudAim.twist = controller.twist;
      hudAim.torsoYaw = controller.torsoYaw;
      view.aimMarker(controller, hudAim);
      hudAim.showHint = steering && !input.touchActive && !input.gamepadActive() && !input.isPointerLocked();
      view.render(dt, driver.alpha, controller, levers);
      const cam = view.camera;   // this frame's camera: rotation.y = torso yaw (0 = -Z, + = left)
      audio.setListener(cam.position.x, cam.position.y, cam.position.z, cam.rotation.y);
      hud.update(dt, hudAim, view.markers);
      needsDraw = false;
      if (!sceneShown && view.cockpitReady) sceneShown = bootView.sceneDrawn();   // [C19/C39] the real, closed cockpit is on screen: the DOM plates may go
    } else if (needsDraw) {
      hudAim.showHint = false;
      hud.update(0, hudAim, view.markers);
      if (!booted) view.poseCamera(controller);   // [C39] never a picture from the arena origin before the first render()
      view.draw();
      needsDraw = false;
      if (!sceneShown && view.cockpitReady) sceneShown = bootView.sceneDrawn();   // [C19/C39]
    }
    syncHudShown();   // [C39]
    // [C60] Defense service: touch context button while the HUD offers it; key label in the prompt (touch: none)
    if (hud.defense) {
      input.touch.setServiceButton(hud.defense.serviceButton === true);
      hud.defense.setServiceKey(input.touchActive ? '' : serviceKeyText);
    }
    touchView.update();
    input.endFrame();
  }

  beginRecording();   // [TM2] tester mode: the first round's log (null with the switch off)
  input.requestPointerLock();   // works only if mounting followed a click (Play button); otherwise the hint asks for one
  frameGate.reset();
  watchBoot(boot);   // [C9] the input comes on when the shutter has opened
  raf = requestAnimationFrame(frame);

  function dispose() {
    if (disposed) return;
    disposed = true;
    closeRecording(TESTER_END.QUIT);   // [TM2] reads the simulation at once; the file is finished in the background
    recPanel?.dispose();
    recPanel = null;
    cancelAnimationFrame(raf);
    clearTimeout(failTimer);
    bootView.dispose();   // [C9]
    boot.dispose();
    if (pump) { clearInterval(pump); pump = 0; }
    for (const off of lobbyUnsubs) off();
    lobbyUnsubs.length = 0;
    driver.dispose();   // network: stops listening on the lobby's channel (the lobby itself stays for the next match)
    window.removeEventListener('resize', resize);
    window.removeEventListener('orientationchange', resize);
    offSettings();   // [C8]
    document.removeEventListener('visibilitychange', onVisibility);
    setRegulationActive(false);
    input.dispose();
    settingsLayer.dispose();   // [C11] before the pause card: closes the Settings screen (its window listeners)
    overlay.dispose();
    touchView.dispose();
    respawn?.dispose();   // [C67]
    hud.dispose();
    announcer.dispose();   // [C59] after the HUD (its onShow targets the HUD)
    view.dispose();
    library.dispose();   // after the view: its models and map objects use the library's geometry / materials
    if (sharedAudio) { audio.reset(); audio.resume(); } else audio.dispose();   // shared: menu sounds keep working
    root.remove();
  }

  return {
    dispose,
    /** Pauses the game and shows the pause overlay (main.js: phone turned to portrait); repeated calls do nothing */
    pause: () => { if (sim.phase === PHASE.PLAYING) pause(); },
    debug: {
      sim, view, input, controller, controls, match, library, audio, driver,
      get announcer() { return announcer; },   // [C59] .announce(id), .state, .status
      pause, resume, restart,
      get paused() { return paused; },
      net: () => (driver.stats ? driver.stats() : null),   // network traffic, RTT, prediction error (C7)
      fps: () => (frameGate.dt > 0 ? 1 / frameGate.dt : 0),
    },
  };
}
