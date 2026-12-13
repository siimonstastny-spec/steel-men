// Steel Men – vstupní bod – SIT
import * as THREE from 'three';
import { createScene } from './core/SceneSetup.js';
import { World } from './game/World.js';
import { ModularMech } from './units/ModularMech.js';
import { Crew } from './units/Crew.js';
import { CommandInput } from './input/CommandInput.js';
import { CameraKeys, initMouseSettings } from './input/CameraKeys.js';
import { installEmbedGuard } from './input/EmbedGuard.js';
import { initGraphics, frameGate, setRegulationActive } from './core/Graphics.js'; // [GFX1] frameGate = FPS cap of the main loop; [GFX2] dynamic resolution on / off
import { pendingBenchmark, pendingBenchmarkResult, startBenchmarkRun, benchmarkRun, benchmarkSceneReady, noteBenchmarkFrame, abortBenchmark, setBenchmarkReload } from './core/GraphicsBenchmark.js'; // [GFX3] graphics test
import { BenchmarkScene } from './game/BenchmarkScene.js'; // [GFX3]
import { BenchmarkPanel, presentBenchmarkOutcome, offerBenchmarkIfDue } from './ui/BenchmarkUi.js'; // [GFX3]
import { getSettings, getAvatarImage, onSettingsChange } from './core/Profile.js';
import { applySavedKeybindings } from './ui/SettingsKeybindings.js';
import { t } from './i18n/i18n.js';
import { RobotProduction } from './ui/RobotProduction.js';
import { loadPartCatalog, MECH_SLOTS } from './game/PartStock.js';
import { MainMenu } from './ui/MainMenu.js';
import { FullscreenOffer } from './ui/FullscreenOffer.js'; // [A5] one-time "turn on full screen" offer in a small window
import { Minimap } from './ui/Minimap.js';
import { Hud } from './ui/Hud.js';
import { EdgeScroll } from './ui/EdgeScroll.js';
import { MAP, MENU, PLAYER_TEAM, TEAMS, basicLoadout, ECONOMY, START_LAYOUT, TEST_SCENE, SIM, NET, NET_LEAVE, SEATS, AIMENU, MAP_MODE_ANY, A4_UI, PLAYER_OPTIONS, SCENARIO, LOADING } from './config.js';
import { assignStarts } from './game/MapStarts.js';
import { validMapId } from './game/MapCatalog.js';
import { loadStats, raceList, raceName, createUnlocks, getStats, unitStats, crewStats, modelRaceOf, partStats, setScenarioContext } from './data/Stats.js';
import { normalizeRaceId, normalizeRaceIds } from './data/FactionIds.js'; // [FN1] old letter keys of stored settings / debug calls
import { commandBus } from './game/commands/CommandBus.js';
import { localTeam, setLocalTeam, isLocal } from './core/LocalPlayer.js';
import { randomSeed } from './core/Rng.js';
import { preloadModels } from './core/AssetLoader.js';
import { loadGlbManifest, hasGlbStructure, hasGlbVehicle } from './units/glb/GlbModels.js'; // [models-cleanup]
import { hasVehicleProc } from './units/ProcVehicle.js';
import { hasProcCrew } from './procedural/crew/ProcCrew.js';
import { useProceduralModel } from './procedural/registry.js';
import { LoadingScreen } from './ui/LoadingScreen.js'; // [W6]
import { SolarInterlude, isSolarInterludeOpen } from './ui/campaign/SolarInterlude.js'; // [SOL1]
import { SolarPrologue } from './ui/campaign/SolarPrologue.js'; // [PRO1] prologue cutscene (runs from CampaignMenu)
import { preloadCssImages } from './ui/CssImagePreload.js'; // [LOADING-CSS] frames / HUD art before the loading screen hides
import { Economy, validPopulationCap } from './game/Economy.js';
import { loadVehicle } from './units/Aircraft.js'; // aircraft → Aircraft, other vehicles → CombatVehicle loader
import { Structure } from './units/Structure.js';
import { BuildMenu, unitName } from './ui/BuildMenu.js';
import { disposeIconRenderer, initIconRenderer, onIconReady, prewarmBuildingIcons, prewarmUnitIcons, prewarmPartIcons } from './ui/IconRenderer.js';
import { Research } from './game/Research.js';
import { superweaponsFromSettings } from './game/Superweapons.js'; // [A9] match option
import { SuperweaponFx } from './procedural/fx/SuperweaponFx.js'; // [A9/B3] superweapon flight + impact visuals
import { ShieldFx } from './game/ShieldFx.js'; // [AB1] shield bubbles / hit flashes (visual only, reads mech shield fields)
import { RankPromotion } from './ui/RankPromotion.js'; // [UPR1] promotion animation above units
import { SuperweaponWarnings, RangeRings } from './ui/SuperweaponUi.js'; // [A9-F4a] strike warnings, aura / detection rings
import { ResearchView } from './ui/ResearchView.js';
import { Match } from './game/Match.js';
import { validConditionForSet } from './game/Victory.js';
import { gameSpeed, formatGameTime } from './game/GameSpeed.js';
import { validPrebuild, prebuildSecondsLeft, PREBUILD } from './game/PreBuild.js';
import { MatchUi } from './ui/MatchUi.js';
import { Production } from './game/Production.js';
import { preloadFootprints } from './game/commands/buildCommands.js';
import * as mp from './net/index.js';
import { applyCoopSeats } from './game/scenario/coop/coopSeats.js'; // [K7] co-op campaign seats (pure)
import { Chat } from './net/Chat.js'; // [N11]
import { ChatBox } from './ui/ChatBox.js'; // [N11]
import { startLoadouts } from './game/StartLoadouts.js';
import { startSetPlan, validStartSet } from './game/StartSets.js'; // [N15] start sets (units a team starts with)
import { startRole, oreSide } from './game/StartGroups.js'; // miners start on the ore side, apart from builders
import { HqBeams } from './game/HqBeams.js';
import { DamageSmokeWiring } from './game/DamageSmokeWiring.js'; // damage smoke on hurt units / buildings (visual)
import { BloodStains } from './game/BloodStains.js'; // [A7] blood stains where crew members die (visual)
import { play as playSound, disposeAudio, unlockAudio, setListenerPosition, setSoundMuted, stopAllSounds, weaponSoundEvent, preloadSounds, setAudibilityTest, defineSoundEvent } from './audio/Sound.js'; // [A6] sounds, [Z1] files / preload / fog
import { announce, lastAlertPosition, announcerState } from './audio/Announcer.js'; // [Z1] announcement queue
import { startLoop, setLoopPosition, stopLoop, updateLoops, loopStats } from './audio/Loops.js'; // [Z1] looping sounds
import { respond } from './audio/CrewVoice.js'; // [Z4] crew responses (debug: steelMen.sound.respond)
import { UnitSounds } from './audio/UnitSounds.js'; // [Z5] engines, drilling, mech steps / servo near the camera
import { GameSounds } from './audio/GameSounds.js'; // [A6] announcements (unit ready, research, under attack…)
import { AttackFlash } from './ui/AttackFlash.js'; // [C1-1]
import { install as installUiSounds } from './audio/UiSounds.js'; // [A6] UI click / hover
import { installDevNotice } from './ui/DevNotice.js'; // [D3] plain corner notice for missing sound files (all sounds)
installDevNotice();
import { RallyMarkers } from './ui/RallyMarkers.js';
import { createAi, updateAis, clearAis, aiTickStats } from './ai/index.js';
import { resolveDoctrine, normalizeDoctrineChoice, doctrineNameKey } from './ai/Doctrine.js'; // [AID1] AI doctrines
import { PerfPanel } from './ui/PerfPanel.js'; // [A4] F2 performance overlay
import { setAlliances, normalizeAlliances, startOrder, alliesOf, areAllies, clampPlayerCount } from './game/Alliances.js';
import { installAiConsole } from './ai/aiVsAi.js';
import { installDeterminismConsole } from './debug/DeterminismHarness.js';
import { installTournamentConsole } from './debug/Tournament.js'; // [A10-tour]
import { saveGame, noteMatchStart, startAutosave, stopAutosave, autosaveNow, isRestoring, canRestoreHere } from './game/SaveGame.js'; // [J1]
import { tester } from './tester/Tester.js'; // [TM1] tester mode: record of every match for analysis (off = no overhead)
import { saveStore, scheduleRestore, takeScheduledRestore } from './core/SaveStore.js'; // [J1]
import { SaveLoadView } from './ui/SaveLoadView.js'; // [J2]
import { continueMultiplayer } from './net/MpContinue.js'; // [A2-net] continued saved multiplayer match
import { choiceDialog } from './ui/ChoiceDialog.js'; // [A2-net] host: end a stuck match
import { setPlayerLabels, playerLabel } from './core/PlayerLabels.js';
import { setPingNameResolver } from './ui/Pings.js';
// [N7] ping messages name AI allies by their N6 name, humans "Player N" (lobby nicknames: later)
setPingNameResolver((team) => playerLabel(team) || window.steelMen?.net?.nameOf(team) || t('ping.player', { n: team + 1 })); // [MP-LEAVE] lobby nickname
// Command executors register themselves on import (src/game/commands/CommandBus.js)
import './game/commands/unitCommands.js';
import './game/commands/productionCommands.js';
import './game/commands/matchCommands.js';
import './game/commands/diplomacyCommands.js'; // [B4] sendTribute
import { PlayerStatsBar } from './ui/PlayerStatsBar.js';
import { DiplomacyView } from './ui/DiplomacyView.js';
import './game/commands/stockCommands.js'; // [F1] registers the sellPart command on every client
import './game/commands/supplyCommands.js'; // [P2711-W3] requestSupply (emergency builder)
import './game/commands/optionCommands.js'; // [P2711-W1] setPlayerOption (no auto-attack on empty mechs)
import './game/commands/scenarioCommands.js'; // [K1] scnSkip, scnGive, scnReinforce (no-ops without world.scenario)
import { StockWindow } from './ui/StockWindow.js'; // [F1] part stock window (key I, buttons in the part factory / assembly bay)
import { oreMultiplierFromSettings } from './game/OreMultiplier.js';
import { startMultiplierFromSettings } from './game/StartMultiplier.js'; // [D4]
import { startResearchFromSettings, applyStartResearch } from './game/StartResearch.js';
import { EconomyAlerts } from './ui/EconomyAlerts.js'; // [D2]
import { spawnProceduralPreview } from './procedural/ProcPreview.js'; // [N3] prototype, console only
import { spawnRobotPreview, spawnPartCompare, spawnRobotCompare } from './procedural/robots/RobotPreview.js'; // [proc-robot] experiment, console only
import { spawnCrewCompare } from './procedural/crew/CrewPreview.js'; // [B6] GLB vs proc crew, console only
import { setHeroCamera, disposeHeroCorpses } from './units/hero/HeroFigure.js'; // [HM4] hero figures: camera for far / off-screen throttling, corpse cleanup
import { loadBuildingStyles, getBuildingStyle } from './procedural/BuildingStyle.js'; // [18A] faction building styles (data/buildingStyles.json)

const { renderer, scene, camera, controls, ground } = createScene(document.getElementById('app'));
setHeroCamera(camera); // [HM4]
// [W6] nothing is drawn behind the main menu: the canvas stays hidden and unrendered until startSimulation()
let worldVisible = false;
renderer.domElement.style.visibility = 'hidden';
const loading = new LoadingScreen();

const world = new World(scene, ground);
world.effects.setTerrain((x, z) => world.heightAt(x, z)); // [FX1] ground / airburst weapon impacts
const hqBeams = new HqBeams(world); // src/game/HqBeams.js – team-coloured beam above each HQ
// [A9] superweapon visuals: simulation events → SuperweaponFx (visual only; payloads are copied by the fx)
const superweaponFx = new SuperweaponFx(scene);
const shieldFx = new ShieldFx(scene); // [AB1] one instance for the persistent world (prunes gone mechs itself)
world.superweapons.on('launch', (e) => superweaponFx.launch(e));
world.superweapons.on('impact', (e) => superweaponFx.impact(e));
let superweaponFxHeadless = false;
applySavedKeybindings();            // remapped keys from the player profile
initGraphics(renderer, scene);      // full / reduced graphics from the profile (live-updates on change)
initMouseSettings(controls);        // mouse sensitivity / invert from the profile
installEmbedGuard();                // iframe (itch.io): keyboard focus, no page scroll / text selection; lives with the page
const cameraKeys = new CameraKeys(camera, controls);
const input = new CommandInput(camera, renderer.domElement, world, { onFocus: (p) => cameraKeys.focus(p), controls }); // right drag = pan
const minimap = new Minimap(world, camera, { onFocus: (p) => cameraKeys.focus(p) }); // #minimap, bottom right
const rankPromotion = new RankPromotion({ world, camera, dom: renderer.domElement }); // [UPR1] one for all matches
const swWarnings = new SuperweaponWarnings({ world, camera, dom: renderer.domElement }); // [A9-F4a] one for all matches (world is one instance)
let rangeRings = null; // [A9-F4a] aura / detection rings of the local player's selection and placement (per match)
const rallyMarkers = new RallyMarkers({ world, input }); // rally point lines of production buildings
const edgeScroll = new EdgeScroll(camera, controls, renderer.domElement); // cursor at the window edge pans (setting)
// In-game HUD (src/ui/Hud.js); spawnPoint = where the next item of a producer appears (no buildings yet)
const hud = new Hud({
  world, input, camera, dom: renderer.domElement,
  focus: (p) => cameraKeys.focus(p),
  // All production queues (BuildMenu) produce at their building
  spawnPoint: (producer) => game.buildMenu?.spawnPointOf(producer) ?? null,
});

// Settings of the running game from the start menu (races[team] = stats.json race key; playerRace / enemyRace
// = races[0] / races[1], kept for older code). unlocks[team] = production unlocked by salvage research
// (Stats.createUnlocks), empty at start. bases[team] = start position of the team.
// [N5] playerCount = seats in the match (races / bases / unlocks have this length), alliances[team] = alliance id
// (src/game/Alliances.js; everybody alone when the settings have none).
const game = {
  playerRace: null, enemyRace: null, races: [], bases: [], menu: null, unlocks: [],
  buildMenu: null, robotProduction: null, match: null, playerCount: 0, alliances: [],
};
const raceOf = (team) => game.races[team] ?? game.races[0];
/** [AID1] Story name of a skirmish / MP AI seat's doctrine (game.aiDoctrineOf = resolved ids, null = no doctrine) */
const doctrineLabel = (team) => (game.aiDoctrineOf?.[team] ? t(doctrineNameKey(game.aiDoctrineOf[team], raceOf(team))) : '');
const withDoctrine = (team) => { const label = doctrineLabel(team); return label ? ` · ${label}` : ''; };

const RESTART_KEY = 'steelMen.restart'; // sessionStorage: settings of a solo restart (survives the reload only)
let lastSoloSettings = null;             // settings of the running solo match (for Restart)
const RESTORE_ERROR_KEY = 'steelMen.restoreError'; // [J1] sessionStorage: message of a failed restore, shown after the reload
const CAMPAIGN_MENU_KEY = 'steelMen.openCampaignMenu'; // [K2] sessionStorage: after a mission "To menu" the reload opens the mission map
let k5Ui = null; // [K5] mechanics HUD / effects / cutscene (src/ui/campaign/k5Ui.js)
let k10Ui = null; // [K10] VORTEX / COUNT UI
let k8Ui = null; // [K8] ARTY / SHIELD / FLOOD effects (src/ui/campaign/k8/k8Ui.js)
let campaignHud = null; // [K2] in-game campaign layer (objectives, dialog, timers, mission end) of the running mission
let tutorialCoach = null; // [UPR2b] tutorial guide of the running mission (UI only, reads world.scenario.tutorial)

/** [J1] player text of a failed restore (hash mismatch / incompatible save / anything else) */
function restoreErrorText(err) {
  if (err?.code === 'hash') return t('save.error.hash');
  if (err?.code === 'incompatible') return t(`save.reason.${err.details?.reason ?? 'unknown'}`);
  return t('save.error.generic', { reason: err?.message ?? err });
}
// [J1/J2] save games: restore needs a fresh page (startGame does not tear down a match) → schedule + reload otherwise
const saveGameUi = { ...saveGame, restore: async (save, opts) => {
  if (!canRestoreHere()) { await scheduleRestore(save); window.location.reload(); return new Promise(() => {}); } // continues in showMenu
  try { return await saveGame.restore(save, opts); } catch (err) {
    if (canRestoreHere()) throw err; // failed before the match was set up (incompatible …): the page is still clean
    // a half-replayed match stays on the page → only a reload gives a clean menu (the error text is shown after it)
    if (err?.code !== 'cancelled') {
      try { sessionStorage.setItem(RESTORE_ERROR_KEY, restoreErrorText(err)); } catch { /* the reload still helps */ }
    }
    window.location.reload(); return new Promise(() => {});
  }
} };
function onSaveRestored() {
  game.menu?.show(false);
  lastSoloSettings = null; // a restored match has no menu settings to restart from
  startAutosave();
  world.paused = false;
  if (world.scenario) { world.scenario.silent = false; campaignHud?.attach(world.scenario); k5Ui?.refresh(); k10Ui?.refresh(); k8Ui?.refresh(); } // [K2] UI events again, state from snapshot(); [K5] k5Ui?.refresh()
  matchUi.toggleMenu(); // the restored match waits in the (pausing) game menu
}
const saveView = new SaveLoadView({
  store: saveStore, saveGame: saveGameUi, loading,
  mapName: () => saveGame.matchMapName() ?? '', // [J1] after a menu start and after a restore
  onRestored: onSaveRestored,
});

// Game menu (Esc / menu button) and the end-of-match screen; quit = reload (the start menu remembers the last choice)
const matchUi = new MatchUi({
  saveLoad: saveView, // [J2] Save / Load buttons (single player only)
  teamName: (i) => (playerLabel(i) || (isLocal(i) ? (getSettings().nickname || t('common.player'))
    : t(areAllies(i, localTeam()) ? 'common.ally' : 'common.enemy'))) + ` (${raceName(raceOf(i))})` + withDoctrine(i), // [AID1] doctrine revealed after the match
  openSettings: (returnTo) => game.menu?.openSettingsFrom(returnTo),
  quit: async () => { try { await autosaveNow(); } catch (err) { console.error(err); } try { await tester.end(); } catch (err) { console.error(err); } disposeIconRenderer(); disposeAudio(); window.location.reload(); }, // [J1] autosave on leaving, [B2] icon renderer freed, [TM1] tester record closed
  // [W5c] solo restart = reload + the last settings with a new seed (startGame does not tear down the previous match)
  restart: () => {
    if (!lastSoloSettings || net) return;
    try { sessionStorage.setItem(RESTART_KEY, JSON.stringify({ ...lastSoloSettings, seed: randomSeed() })); } catch { return; }
    Promise.resolve().then(() => tester.end()).catch((err) => console.error(err)).finally(() => window.location.reload()); // [TM1] close the tester record first
  },
  canRestart: () => !!lastSoloSettings,                        // [W5c] only a match started from the menu can restart
  net: () => net,                                              // multiplayer pause goes through the lockstep
  nickname: () => getSettings().nickname || t('common.player'), // "{name} paused the game"
  notify: (text) => { if (!isRestoring()) hud.message(text); }, // [P2711-W3] "Player X was defeated" (not again while a save replays)
});
input.onGameMenu = () => matchUi.toggleMenu();
// [B4] player score bar above the minimap and the diplomacy menu (U / HUD button)
const nameOf = (team) => playerLabel(team) || (isLocal(team) ? (getSettings().nickname || t('common.player'))
  : window.steelMen?.net?.nameOf?.(team) || t('ping.player', { n: team + 1 }));
const statsBar = new PlayerStatsBar({ nameOf: (team) => nameOf(team) + withDoctrine(team) }); // [AID1] AI doctrine name visible in the match
const perfPanel = new PerfPanel(); // [A4] measures outside the simulation only (performance.now never feeds the state)
let perfTickMs = -1, perfAiMs = -1, perfTicks = 0, perfLastFrameMs = 0, perfCountFrames = 0; // tick / AI ms summed over the frame, perfTicks = ticks in it
const diplomacy = new DiplomacyView({ nameOf });
const stockWindow = new StockWindow(); // [F1]
input.onStockWindow = () => stockWindow.toggle();
let econAlerts = null; // [D2] no main building / low energy; created at the first match (needs loaded stats)

// Debug handle for the browser console, e.g. steelMen.input.selection, steelMen.game.playerRace
// commandBus: steelMen.commandBus.submit({...}); world.stateHash() / world.rng / world.tick for determinism checks
// startGame(settings): console tests of N players, e.g. steelMen.startGame({ playerCount: 4, alliances: [0, 0, 1, 1], … })
window.steelMen = { renderer, world, input, scene, camera, controls, game, minimap, hud, edgeScroll, commandBus, gameSpeed, startGame, statsBar, diplomacy, loading, stockWindow, saveGame, saveStore, perfPanel, aiTickStats, rankPromotion, tester };installAiConsole(); // steelMen.ai.start / fastForward / report / log / stop (AI vs AI test)
installDeterminismConsole(); // [I1] steelMen.det – determinism runs (docs/notes/i1-determinism.md)
installTournamentConsole(); // [A10-tour] steelMen.tour – AI-vs-AI tournament, continues itself after a reload (docs/notes/a10-tour.md)
window.steelMen.path = { run: (opts) => import('./debug/pathProbe.js').then((P) => P.runPathProbe(opts)) }; // [pathfinding-v2] steelMen.path.run({ only: 'tower' })
window.steelMen.formation = { run: (opts) => import('./debug/formationProbe.js').then((F) => F.runFormationProbe(opts)) }; // [UPR2] steelMen.formation.run({ scenario: 'gap', n: 8, mode: 'box' })
window.steelMen.mechV2Stats = () => import('./units/v2/MechV2Batcher.js').then((B) => B.mechV2Stats(scene)); // [V2R-W1] V2 mech draw calls / LOD / triangles
window.steelMen.modelBudget = (opts) => import('./procedural/debug/ModelBudget.js').then((B) => B.runModelBudget(opts)); // [B4] model triangle / draw call budget
window.steelMen.sound = { play: playSound, unlock: unlockAudio, stopAll: stopAllSounds, dispose: disposeAudio, weapon: weaponSoundEvent, define: defineSoundEvent, preload: preloadSounds, announce, announcer: announcerState, lastAlert: lastAlertPosition, startLoop, setLoopPosition, stopLoop, loops: loopStats, respond }; // [A6] steelMen.sound.play('shotCannon'), [Z1], [Z4]
input.onJumpToAlert = () => { const p = lastAlertPosition(); if (p) cameraKeys.focus(p); }; // [Z1]
installUiSounds(); // [A6]
const listenerRight = new THREE.Vector3(); // [A6] camera right vector for stereo pan (reused every frame)
// [N3] procedural factory preview: p = await steelMen.spawnProceduralPreview('mars', '#c8302c', {x, y, z}); p.dispose()
// [FN1] the race arguments of these debug helpers also take an old letter (normalizeRaceId)
window.steelMen.spawnProceduralPreview = (race = 'earth', color = '#3a5ccc', pos = { x: 0, y: 0, z: 0 }, opts) =>
  spawnProceduralPreview(scene, pos, normalizeRaceId(race), color, opts);
// [proc-robot] p = await steelMen.spawnRobotPreview('mercury', '#3a5ccc', {x, y, z}, { combos: 'all', original: true }); p.dispose()
window.steelMen.spawnRobotPreview = (race = 'mercury', color = '#3a5ccc', pos = { x: 0, y: 0, z: 0 }, opts) =>
  spawnRobotPreview(scene, Array.isArray(race) ? normalizeRaceIds(race) : normalizeRaceId(race), color, pos, opts);
// [B6] GLB (left) vs proc (right) comparisons: p = await steelMen.spawnPartCompare('earth', 'legs', ['Recon']); p.dispose()
window.steelMen.spawnPartCompare = (race, slot, sets, pos, opts) => spawnPartCompare(scene, race === undefined ? race : normalizeRaceId(race), slot, sets, pos, opts);
window.steelMen.spawnRobotCompare = (race, combos, pos, opts) => spawnRobotCompare(scene, race === undefined ? race : normalizeRaceId(race), combos, pos, opts);
window.steelMen.spawnCrewCompare = (pos, opts) => spawnCrewCompare(scene, pos, opts);

// Místa pro nové roboty: řady po 5 vedle sebe
// Spawn areas = map start positions (world.map.startPositions): player at 0, enemy at the opposite one
let spawnBase = { x: 0, z: 0, yaw: Math.PI };
let enemyBase = { x: 0, z: -150, yaw: 0 };
let spawnCount = 0;
const mechSpawnAt = (i) => ({ x: spawnBase.x + ((i % 5) - 2) * 30, z: spawnBase.z - Math.floor(i / 5) * 35 });
function nextSpawn() { return mechSpawnAt(++spawnCount); } // 1, 2, 3 -> x = -30, 0, 30

// Crew squads appear at the training area in front of the mechs, in rows of 4
let crewCount = 0;
const crewSpawnAt = (i) => ({ x: spawnBase.x - 24 + (i % 4) * 16, z: spawnBase.z + 28 + Math.floor(i / 4) * 16 });
function nextCrewSpawn() { return crewSpawnAt(crewCount++); }

// ---------- test setup ----------

// Starting robots: loadouts from parts the race may build (src/game/StartLoadouts.js, config LOADOUT)
// Enemy test squad in front of its base, crewed so they fight back; order matches LOADOUT.enemy
const ENEMY_SQUAD_SPOTS = [{ x: -25, z: 0 }, { x: 25, z: 0 }];
// Test scene seats: the test units are set up for team 0 and an enemy at team 1 (who sits at this computer is
// localTeam() – UI code must use that, not these constants)
const ENEMY_TEAM = 1;

// ---------- production spawns (deterministic) ----------

/**
 * Units produced in buildings (World.spawnDeferred): the entity id is reserved at the request and the unit
 * appears SIM.spawnDelayTicks later in front of its building, in request order – the same tick on every client,
 * independent of how fast the model loads. Team and race come from the producing building.
 * Simulation code (production, AI) calls these as world.spawn.mech / crew / vehicle; each returns a Promise of
 * the unit with `.eid` = the reserved id.
 */
const spawners = {
  /** Assembled mech (RobotAssemblyBay) walks out in front of its building */
  mech(loadout, structure) {
    const { team } = structure;
    const race = raceOf(team);
    const n = ++spawnCount;
    return world.spawnDeferred(
      () => new ModularMech(loadout, { name: t('unit.mechName', { n, race: raceName(race) }), team, race }).load(),
      (mech) => { const p = structure.nextSpawnPoint(); return world.addMech(mech, p.x, p.z, p.yaw); },
    );
  },
  /** Trained crew squad in front of the training building */
  crew(structure) {
    const { team } = structure;
    const race = raceOf(team);
    const n = ++crewCount;
    return world.spawnDeferred(
      () => new Crew(race, { name: t('unit.crewName', { n, race: raceName(race) }), nameIndex: n, team }).load(),
      (crew) => { const { x, z, yaw = Math.PI } = structure.nextSpawnPoint(); return world.addCrew(crew, x, z, yaw); },
    );
  },
  /** Produced vehicle (armed ones are CombatVehicles) */
  vehicle(id, structure) {
    const { team } = structure;
    return world.spawnDeferred(
      () => loadVehicle(id, raceOf(team), { team, name: unitName('vehicles', id) }),
      (v) => { const p = structure.nextSpawnPoint(); return world.addVehicle(v, p.x, p.z, p.yaw); },
    );
  },
};
world.spawn = spawners;

/**
 * The same deterministic spawns in the callback shape of Production.js (agent PROD): the spawn point `at`
 * {x, z, yaw} was already taken by the simulation. Wiring: new Production(world, { ..., spawn: productionSpawners }).
 */
const productionSpawners = {
  vehicle: (team, race, id, at) => world.spawnDeferred(
    () => loadVehicle(id, race, { team, name: unitName('vehicles', id) }),
    (v) => world.addVehicle(v, at.x, at.z, at.yaw),
  ),
  crew: (team, race, at) => {
    const n = ++crewCount;
    return world.spawnDeferred(
      () => new Crew(race, { name: t('unit.crewName', { n, race: raceName(race) }), nameIndex: n, team }).load(),
      (crew) => world.addCrew(crew, at.x, at.z, at.yaw ?? Math.PI),
    );
  },
  mech: (team, race, loadout, at) => {
    const n = ++spawnCount;
    return world.spawnDeferred(
      () => new ModularMech(loadout, { name: t('unit.mechName', { n, race: raceName(race) }), team, race }).load(),
      (mech) => world.addMech(mech, at.x, at.z, at.yaw),
    );
  },
};
game.productionSpawners = productionSpawners;

/** Loads in parallel, then adds in the listed order: entity ids follow the add order and must match on every client */
async function loadThenAdd(jobs) {
  const objects = await Promise.all(jobs.map((job) => job.load()));
  return objects.map((obj, i) => jobs[i].add(obj));
}

/**
 * Model paths a match with these races may produce (crews, buildable vehicles / structures with turrets, basic
 * mech parts) – preloaded into the AssetLoader cache so productions load from memory.
 */
/**
 * [models-cleanup] True when a vehicle / building is drawn by its own model (approved Blender GLB or procedural), so its
 * old concept GLB (stats.model, turret.models) is never loaded. Buildings with simBody need no GLB for the footprint
 * (Structure.modelFootprint). Needs the GLB manifest loaded (loadGlbManifest).
 */
function drawsOwnModel(group, id, race, u) {
  if (group === 'vehicles') return hasGlbVehicle(id, race) || hasVehicleProc(u);
  return !!u.simBody && (hasGlbStructure(id, race) || useProceduralModel(id));
}

function matchModelPaths(races) {
  const s = getStats();
  const paths = [];
  for (const race of new Set(races.filter(Boolean))) { // [A8] seats without a race load nothing
    const crew = crewStats(race);
    // [models-cleanup] old crew GLB only when it draws the figures (Crew.load: sizes from crew.simBody)
    if (!(crew.simBody && (hasGlbVehicle('crew', race) || hasProcCrew(race)))) paths.push(crew.model, crew.animationSource);
    paths.push(...Object.values(basicLoadout(modelRaceOf(race) ?? race))); // [N17] stand-in models of Mercury
    for (const group of ['vehicles', 'structures']) {
      for (const [id, raw] of Object.entries(s[group] ?? {})) {
        if (raw.buildable === false) continue; // never produced (starting units are loaded already)
        try {
          const u = unitStats(group, id, race);
          if (drawsOwnModel(group, id, race, u)) continue; // [models-cleanup] the old concept GLB is never read

          const turrets = u.turret?.models;
          paths.push(u.model, turrets ? turrets[race] ?? Object.values(turrets)[0] : null);
        } catch (err) { console.warn(err); }
      }
    }
  }
  return paths;
}

// ---------- economy: starting base, produced vehicles ----------

/** [N5] A per-team settings list cut / filled to `count` seats: list[team], else fallback(team) */
function seatList(list, count, fallback) {
  return Array.from({ length: count }, (_, team) => list?.[team] ?? fallback(team));
}

/** Point relative to a start position: forward = towards the map centre (start yaw), side = to the right */
function startOffset(base, { forward, side }) {
  const fx = Math.sin(base.yaw);
  const fz = Math.cos(base.yaw);
  return { x: base.x + fx * forward - fz * side, z: base.z + fz * forward + fx * side };
}

// Starting / test units below are loaded in parallel but added in a fixed order (loadThenAdd), before the
// simulation starts – so their entity ids are the same on every client.

/**
 * Starting units of a team: the chosen start set (game.startSet → StartSets.startSetPlan) at its start position
 * (START_LAYOUT). Fixed creation order: buildings, vehicles, the set's mech, its crews (the first one boards the mech).
 * The same for every team, AI included.
 * @returns {{load, add}[]} jobs for loadThenAdd
 */
function startingBaseJobs(team, race, base, catalog) {
  const plan = startSetPlan(game.startSet, race, getStats(), catalog);
  // builder / miner spots lie on opposite sides: mirror both when the nearest ore is on the builders' side
  const roles = plan.vehicles.map(({ id }) => startRole(getStats(), 'vehicle', id));
  const minerSpot = plan.vehicles[roles.indexOf('miner')]?.spot;
  const ore = oreSide(base, world.map?.oreDeposits);
  if (minerSpot && ore !== 0 && Math.sign(minerSpot.side) === -ore) {
    plan.vehicles.forEach((v, i) => { if (roles[i] !== 'army') v.spot = { ...v.spot, side: -v.spot.side }; });
  }
  const jobs = [
    ...plan.structures.map(({ id, spot }) => ({
      load: () => new Structure(id, race, { team, complete: true, yaw: base.yaw, name: unitName('structures', id) }).load(),
      add: (s) => { const { x, z } = startOffset(base, spot); return world.addStructure(s, x, z); },
    })),
    ...plan.vehicles.map(({ id, spot }) => ({
      load: () => loadVehicle(id, race, { team, name: unitName('vehicles', id) }), // armed ones are CombatVehicles
      add: (v) => { const { x, z } = startOffset(base, spot); return world.addVehicle(v, x, z, base.yaw); },
    })),
  ];
  let mech = null;
  if (plan.mech) {
    jobs.push({
      load: () => new ModularMech(plan.mech.loadout, { race, team }).load(),
      add: (m) => {
        mech = m;
        m.name = t('unit.mechName', { n: ++spawnCount, race: raceName(race) });
        const { x, z } = startOffset(base, plan.mech.spot);
        return world.addMech(m, x, z, base.yaw);
      },
    });
  }
  plan.crews.forEach(({ spot, boardMech }, i) => jobs.push({
    load: () => new Crew(race, { team, name: t('unit.crewName', { n: i + 1, race: raceName(race) }), nameIndex: i + 1 }).load(),
    add: (crew) => {
      const { x, z } = startOffset(base, spot);
      world.addCrew(crew, x, z, base.yaw);
      if (boardMech && mech) mech.boardCrew(crew);
      return crew;
    },
  }));
  return jobs;
}

/** Test scene (?test=1 / steelMen.startTestScene()): the player also gets the finished robot production buildings (TEST_SCENE.structures) */
function testStructureJobs(team, race, base) {
  return TEST_SCENE.structures.map((id) => ({
    load: () => new Structure(id, race, { team, complete: true, yaw: base.yaw, name: unitName('structures', id) }).load(),
    add: (s) => {
      const { x, z } = startOffset(base, START_LAYOUT[id] ?? START_LAYOUT.fallback);
      return world.addStructure(s, x, z);
    },
  }));
}

/** Enemy test squad: crewed mechs around the enemy start */
function enemyJobs(race, loadouts) {
  return loadouts.map((loadout, i) => ({ loadout, ...ENEMY_SQUAD_SPOTS[i % ENEMY_SQUAD_SPOTS.length] })).map(({ x, z, loadout }, i) => ({
    load: () => Promise.all([
      new ModularMech(loadout, { name: `Nepřítel ${i + 1} (${raceName(race)})`, team: ENEMY_TEAM, race }).load(),
      new Crew(race, { name: `Nepřátelská posádka ${i + 1}`, team: ENEMY_TEAM }).load(),
    ]),
    add: ([mech, crew]) => {
      world.addMech(mech, enemyBase.x + x, enemyBase.z + z, enemyBase.yaw); // offsets around the enemy start
      world.addCrew(crew, enemyBase.x + x, enemyBase.z + z);
      mech.boardCrew(crew);
      return mech;
    },
  }));
}

/**
 * Builds the test scene for the settings chosen in the start menu.
 * @param {{races: string[], colors: string[], friendlyFire: object, seed?: number|string}} settings
 *   races/colors: index = team (0 player, 1 enemy); seed = simulation seed (multiplayer: from the host;
 *   missing = random, single player)
 *   [N5] playerCount (2–8, missing = 2) = seats 0..playerCount-1 take part; alliances[team] = alliance id (missing =
 *   everybody alone); races / colors / seats / aiDifficulty are read for those seats only. Test units: seats 0 and 1
 *   as before, the other seats get only their starting base.
 */
async function startGame(settings) {
  stopSimulation();
  // [FN1] settings from older storage (solo restart, tester, tournament plan, debug calls) may still name factions by letter
  if (Array.isArray(settings?.races)) settings = { ...settings, races: normalizeRaceIds(settings.races) };
  // [GFX1] campaign solar interlude BEFORE loading: nothing of the mission is loaded yet and its own renderer is gone before
  // loading starts. Solo: first time per mission; co-op: every time on both sides (the loading barrier keeps them together).
  const sc = settings.campaign;
  if (sc?.campaignId && !sc.autopilot && !settings.fixedPlayerOptions
    && SolarInterlude.shouldPlay(sc, { ignoreSeen: Boolean(settings.multiplayer) })) {
    const si = new SolarInterlude({ parent: document.body });
    try { await si.play({ campaignId: sc.campaignId, missionId: sc.missionId }); } finally { si.dispose(); }
  }
  loading.begin(settings.multiplayer ? 6 : 5); // [W6] steps: data, map, base, units, models (+ players in multiplayer)
  clearAis();
  if (!settings.multiplayer) stopNet(); // a single-player start ends any previous lockstep match
  setLocalTeam(settings.localTeam ?? PLAYER_TEAM); // single player sits at seat 0; multiplayer: the seat this client took
  world.multiplayer = Boolean(settings.multiplayer); // cheats (debugXp / debugDamage) are refused in multiplayer
  commandBus.reset();
  gameSpeed.reset(settings.speed); // N4: invalid / missing = 1×
  game.prebuild = validPrebuild(settings.prebuild); // [N8] minutes, 0 = off
  game.startSet = null; // [N15] validated below, once stats.json is loaded (menu / profile / host message value)
  fixedPlayerOptions = Boolean(settings.fixedPlayerOptions); // [K1] determinism harness
  // [K1] campaign mission: the previous scenario goes first, then the mission derives the ordinary settings (DESIGN.md 4.1)
  tutorialCoach?.dispose(); tutorialCoach = null; // [UPR2b] before the HUD it draws into
  campaignHud?.dispose();
  campaignHud = null;
  k5Ui?.dispose(); k5Ui = null; // [K5]
  k10Ui?.dispose(); k10Ui = null; // [K10]
  k8Ui?.dispose(); k8Ui = null; // [K8]
  world.scenario?.dispose?.();
  world.scenario = null;
  let campaign = null;
  // [LOADING] faction look at once from the campaign file (prepareCampaign imports the scenario engine first – slow)
  let lookRace = null;
  if (settings.campaign?.campaignId) {
    try {
      const res = await fetch(`${SCENARIO.campaignsUrl}${settings.campaign.campaignId}.json`);
      if (res.ok) lookRace = (await res.json()).race ?? null;
    } catch { /* no early look: set below from the seats */ }
    if (lookRace) await setCampaignLoadingLook(lookRace);
  }
  if (settings.campaign) {
    try { campaign = await prepareCampaign(settings.campaign); } catch (err) {
      console.error(err); // invalid / missing mission: back to the mission map instead of a stuck loading screen
      loading.hide(); hud.message(t('menu.errorLoading')); game.menu?.show('campaign');
      return;
    }
    settings = { ...settings, ...campaign.settings };
    if (settings.multiplayer && settings.coopRole) settings = applyCoopSeats(settings, campaign.def, settings.coopRole); // [K7] co-op: own side human, partner remote, localTeam A / B
    setLocalTeam(settings.localTeam ?? PLAYER_TEAM); // the mission may seat the player elsewhere than seat 0
  }
  // [N5] Seats of the match: the first playerCount teams (missing = PLAYERS.default = the old 1-on-1); every per-team
  // list from the settings is cut to that length. Alliances are set before anything is added (Combat / fog read them).
  const playerCount = clampPlayerCount(settings.playerCount);
  game.playerCount = playerCount;
  game.races = seatList(settings.races, playerCount, () => settings.races?.[0] ?? raceList()[0]?.key);
  game.alliances = normalizeAlliances(playerCount, settings.alliances);
  setAlliances(game.alliances);
  // [N6] AI names and avatars (UI only, never read by the simulation)
  setPlayerLabels(Array.from({ length: playerCount }, (_, i) => (settings.seats?.[i] === 'ai' || settings.seats?.[i] === 'script' // [K1] scripted mission sides
    ? { name: settings.aiNames?.[i] ?? null, avatar: settings.avatars?.[i] ?? null }
    : { human: true, image: i === (settings.localTeam ?? PLAYER_TEAM) ? getAvatarImage() : (settings.avatarImgs?.[i] ?? '') }))); // [UISMALL]
  const [playerRace, enemyRace] = game.races;
  game.playerRace = playerRace;
  game.enemyRace = enemyRace;
  if (!lookRace) await setCampaignLoadingLook(game.races[localTeam()] ?? playerRace); // [LOADING] every match (skirmish, MP, test missions): own faction look
  game.victory = settings.victory; // VICTORY.conditions id (Match validates it)
  game.unlocks = game.races.map(() => createUnlocks());
  // Game rules from the menu; World.js owns the defaults, this only overrides the chosen ones
  world.settings ??= {};
  world.settings.playerCount = playerCount;      // FogOfWar grids, UI (read only)
  world.settings.alliances = [...game.alliances]; // UI (read only); the simulation asks src/game/Alliances.js
  world.settings.friendlyFire = { ...MENU.friendlyFire, ...settings.friendlyFire };
  world.settings.fogOfWar = settings.fogOfWar ?? MENU.defaultFogMode; // 'unexplored' | 'explored' | 'off'
  world.settings.superweapons = superweaponsFromSettings(settings); // [A9] lobby option, missing = on
  world.superweapons.reset(); // [A9] no strike of a previous match survives, strike ids start over
  superweaponFx.setHeadless(true); superweaponFx.setHeadless(superweaponFxHeadless); // [A9] drop visuals still running from the last match
  world.settings.ui = { ...world.settings.ui, ...getSettings().ui }; // alwaysShowHealthBars, alwaysShowBuildProgress
  // Team colours are set before any unit loads, so every model is painted once in the chosen colour
  (settings.colors ?? []).slice(0, playerCount).forEach((color, team) => { if (color) world.setTeamColor(team, color); });
  // Seed first: map start assignment and deposit placement depend on it (multiplayer: the host's seed, same everywhere)
  const urlSeed = new URLSearchParams(window.location.search).get('seed');
  const seed = settings.seed ?? (urlSeed !== null ? Number(urlSeed) : randomSeed());
  loading.step('map');
  // [MAP-MODES] debug: ?map=<id> starts any listed map (incl. campaign-only) in a single-player game
  const urlMap = new URLSearchParams(window.location.search).get('map');
  const mapId = !settings.multiplayer && urlMap ? urlMap : settings.map;
  const map = await world.loadMap(validMapId(mapId, MAP_MODE_ANY)); // terrain, obstacles, super node, fog of war
  // Start positions: picks from the menu / host first; 2 players on their own = start 0 and the opposite one (as before)
  const order = assignStarts({ map, count: playerCount, alliances: game.alliances, picks: settings.startPicks, seed });
  game.bases = order.map((i) => map.startPositions[i]);
  world.teamStarts = [...game.bases]; // AI: own / allied starts are not scouted (Perception.otherStarts)
  spawnBase = game.bases[PLAYER_TEAM];
  enemyBase = game.bases[ENEMY_TEAM];
  // Economy: accounts with the starting resources, energy cap and deposits from the new-game menu
  world.settings.economy = {
    energyCap: settings.energyCap ?? ECONOMY.defaultEnergyCap,
    populationCap: validPopulationCap(settings.populationCap), // [W5b] 100..500 | Infinity
    oreMultiplier: oreMultiplierFromSettings(settings), // [B1] 0.5 | 1 | 2 | 4 | 'infinite'
    startMultiplier: startMultiplierFromSettings(settings), // [D4] starting resources 0.5 | 1 | 2 | 4 | 'infinite'
  };
  loading.step('data');
  await Promise.all([loadStats(), loadBuildingStyles()]); // [18A] styles before any procedural building is created
  game.startSet = validStartSet(settings.startSet, getStats()); // [N15] multiplayer: the host's settings.startSet
  game.victory = validConditionForSet(game.victory, game.startSet, getStats()); // a set without a main building cannot play 'mainBuilding'
  world.economy = new Economy(world, { races: game.races, startSet: game.startSet, ...world.settings.economy });
  map.placeDeposits?.(seed); // ASCII maps: deposits on random field cells from the match seed
  world.economy.setupDeposits(map);
  // Research per team (src/game/Research.js): no sharing with allies, unlocks go into game.unlocks[team]
  world.research?.dispose?.(); // [A9] frees the previous match's research context in Stats
  world.research = new Research(world, { races: game.races, unlocks: game.unlocks });
  if (!campaign) applyStartResearch(world.research, startResearchFromSettings(settings)); // [K1] a mission grants research through its tech filter
  // Production of every team inside the simulation (Production.js); units appear through the deterministic spawners
  world.production = new Production(world, {
    races: game.races, unlocks: game.unlocks, catalog: await loadPartCatalog(), spawn: productionSpawners,
  });
  // A finished unit waits when its building is boxed in (Production holds it at 100 %): tell the owner
  world.production.onSpawnBlocked?.((item) => { if (isLocal(item.team)) hud.message(t('prod.spawnBlocked')); });
  hqBeams.dispose?.(); // beams of the previous match
  // Building footprints must be cached before any build command runs (validation reads them synchronously)
  loading.step('base');
  await Promise.all([...new Set(game.races)].map((race) => preloadFootprints(race)));
  cameraKeys.focus(game.bases[localTeam()] ?? spawnBase);
  try {
    // Starting base of every seat in seat order (the chosen start set; test scene only with ?test=1)
    const catalog = await loadPartCatalog();
    if (campaign) await startScenario(campaign, settings.campaign, catalog); // [K1] mission placement + world.scenario
    else await loadThenAdd(game.races.flatMap((race, team) => startingBaseJobs(team, race, game.bases[team], catalog)));
  } catch (err) { console.error(err); }
  loading.step('units');
  if (!settings.multiplayer && new URLSearchParams(window.location.search).get('test') === '1') await startTestScene();
  await initUi();
  if (campaign && world.scenario) await setupCampaignHud(settings.campaign); // [K2] after initUi: the match exists
  if (campaign && world.scenario) await setupK5Ui(); // [K5]
  if (campaign && world.scenario) await setupK10Ui(); // [K10]
  if (campaign && world.scenario) await setupK8Ui(); // [K8]
  cameraKeys.focusStart(startCameraPoint(game.bases[localTeam()] ?? spawnBase)); // [UX1] HUD exists now: centre above it
  try { await preloadSounds(); } catch (err) { console.warn(err); } // [Z1] decode sound files before the match
  await preloadCssImages(); // [LOADING-CSS] HUD frames / panel art are drawn complete when the loading screen goes
  // [W6] the models of later productions are cached before the match starts: nothing pops in during play
  loading.step('models');
  try { await loadGlbManifest(); await preloadModels(matchModelPaths(game.races)); } catch (err) { console.warn(err); }
  // ?seed=123 in the URL fixes the seed (determinism checks: same seed + same commands = same world.stateHash())
  noteMatchStart(settings, seed); // [J1] record: settings + seed, AI seats run live on restore
  // [LOADING] solo match (skirmish or campaign): the match is drawn under the loading screen (shaders warm up), but no tick
  // runs until Continue; multiplayer / co-op: Continue of every human in startMultiplayer ([LOADING-MP])
  startHeld = !settings.multiplayer && !settings.campaign?.autopilot && !fixedPlayerOptions && loading.visible; // autopilot / fixedPlayerOptions = test harnesses
  startSimulation(seed);
  tester.begin({ world, game }); // [TM1] tester mode: record of this match (no-op when off / restoring a save)
  // Idle HoverTrucks repair / finish nearby work if this player wants it (profile; a command, so every client agrees).
  // Multiplayer submits it in startMultiplayer AFTER net.start(): before that the bus is still local and the command
  // would run on this client only (desync 2026-11-22, docs/desync/).
  if (!settings.multiplayer) { submitAutoAssist(); submitPlayerOptions(); }
  game.aiDifficulty = settings.aiDifficulty ?? []; // [K7] AI of a continued co-op match is re-created with the same difficulty
  // [AID1] doctrine choice per AI seat (id | random; missing = fallback) → resolved from the match seed on every machine
  // (stats bar names it everywhere; only the host's AIs use it). Campaign sides have no doctrine.
  game.seed = seed;
  game.aiDoctrine = settings.aiDoctrine ?? [];
  game.aiDoctrineOf = game.races.map((_, team) => ((settings.seats?.[team] ?? SEATS.defaults[team] ?? SEATS.defaultOther) === 'ai' && !campaign
    ? resolveDoctrine(game.aiDoctrine[team], seed, team) : null));
  // Computer players (src/ai): outside the simulation, commands only; in multiplayer only the host runs them
  if (!settings.multiplayer || settings.isHost) {
    game.races.forEach((race, team) => {
      const seat = settings.seats?.[team] ?? SEATS.defaults[team] ?? SEATS.defaultOther;
      if (seat !== 'ai') return;
      createAi({
        world, commandBus, team, race,
        doctrine: game.aiDoctrineOf[team] ?? undefined, // [AID1]
        difficulty: settings.aiDifficulty?.[team] ?? AIMENU.defaultDifficulty,
        unlocks: game.unlocks[team],
        allies: alliesOf(team), // never attacked (Perception also asks Alliances directly)
      });
    });
  }
  if (!settings.multiplayer) startAutosave(); else stopAutosave(); // [J1]
  if (startHeld) { // [LOADING] time, AI, scenario and game sounds start with the Continue button (tick 0 until then)
    await loading.waitForContinue(); // [SOL1] the solar interlude now plays before loading (top of startGame, [GFX1])
    if (startHeld && hasMissionIntro()) { loading.hide(); await k5Ui?.playIntro(); k5Ui?.finishIntro(); } // [M05] still tick 0
    simAccumulator = 0;
    startHeld = false;
  }
}

/** [LOADING] Campaign look of the loading screen for `race`: uiColor (stats.json) + logo (buildingStyles.json emblem) */
async function setCampaignLoadingLook(race) {
  if (!loading.visible) return;
  const ui = getStats()?.races?.[race]?.uiColor ?? {};
  let emblem = null;
  try {
    await loadBuildingStyles();
    const e = getBuildingStyle(race)?.emblem;
    if (e?.paths?.length) emblem = { path: e.paths.join(' '), color: e.color };
  } catch (err) { console.warn('[loading] emblem', err); }
  loading.setCampaign({ race, primary: ui.primary, accent: ui.accent, neon: ui.neon, emblem });
}

/** [UX1] Where the camera looks at match start: own main building, else the first own unit, else the start position */
function startCameraPoint(fallback) {
  const team = localTeam();
  const own = (o) => o.team === team && !o.destroyed && !o.removed;
  const pick = world.structures.find((s) => own(s) && s.stats?.hq)
    ?? world.structures.find(own) ?? world.units.find(own);
  return pick?.position ?? fallback;
}

/**
 * [K1] Campaign mission, step 1 (before the seats are set up): campaign data, validated MissionDef and the ordinary match
 * settings derived from it. Modules are imported on demand: a normal match never loads the scenario engine.
 * @param {{campaignId: string|null, missionId: string, mission: object, difficulty: string, coop: boolean}} c settings.campaign
 */
async function prepareCampaign(c) {
  const [{ loadCampaignData, loadCampaign, validateMission }, { missionSettings }] = await Promise.all([
    import('./game/scenario/MissionLoader.js'), import('./game/scenario/MissionSetup.js'),
    import('./game/scenario/k3b/index.js'), // [K3b] mechanics register their conditions / actions (before validateMission)
    import('./game/scenario/k3a/index.js'), // [K3a] losses + scenario extension (before validateMission and new Scenario)
    import('./game/scenario/k5/index.js'), // [K5] map mechanics (sun / front / storm), cutscene, shipLaunch (before validateMission and new Scenario)
    import('./game/scenario/k6/index.js'), // [K6] Mercury M5–M13 engine additions (before validateMission and new Scenario)
    import('./game/scenario/k9/index.js'), // [K9] DETECT + Earth scripts (before validateMission and new Scenario)
    import('./game/scenario/k10/index.js'), // [K10] Mars mechanics (GROW, clanJoins, VORTEX, COUNT) – before validateMission and new Scenario
    import('./game/scenario/k8/index.js'), // [K8] SHIELD extension k8 + action shield / condition shieldUp (before validateMission and new Scenario)
  ]);
  const data = await loadCampaignData();
  data.campaign = c.campaignId ? await loadCampaign(c.campaignId) : null; // ?mission=<id> test missions belong to no campaign
  data.campaignInfo = data.campaign; // [K2] mission order for the progress (CampaignHud), also of the debug campaign
  if (data.campaign?.debug) data.campaign = null; // debug test campaign (menu ?testCampaign=1): no tech filter, the mission's own profile
  const { def, errors } = validateMission(c.mission, data, { coop: Boolean(c.coop), tutorial: c.tutorial === true }); // [UPR2b] tutorial = start option
  if (errors?.length) console.warn(`[K1] mission ${c.missionId}:`, errors);
  if (!def) throw new Error(`mission ${c.missionId} is not valid`);
  return { def, data, settings: missionSettings(c, def) };
}

/**
 * [K1] Campaign mission, step 2 (Economy / Research / Production and footprints exist): difficulty, tech, placement in a
 * fixed order (same entity ids on every client), then world.scenario – before startSimulation (DESIGN.md 4.1).
 */
async function startScenario({ def, data }, c, catalog) {
  const [{ computeDifficulty }, { buildTech }, { scenarioPlacementJobs }, { Scenario }] = await Promise.all([
    import('./game/scenario/Difficulty.js'), import('./game/scenario/TechFilter.js'),
    import('./game/scenario/MissionSetup.js'), import('./game/scenario/Scenario.js'),
  ]);
  const coop = Boolean(c.coop);
  const profileId = data.campaign?.difficultyProfile ?? c.mission?.profile ?? null; // test missions name their own profile
  const diff = computeDifficulty({ profiles: data.profiles, profileId, difficulty: c.difficulty, coop, mission: def });
  const tech = buildTech({ campaign: data.campaign, missionId: c.missionId, mission: def, stats: getStats(), profiles: data.profiles });
  if (tech.warnings?.length) console.warn(`[K1] tech ${c.missionId}:`, tech.warnings);
  await loadThenAdd(scenarioPlacementJobs(world, def, { bases: game.bases, catalog, data }));
  try {
    world.scenario = new Scenario(world, def, { campaignId: c.campaignId, missionId: c.missionId, difficulty: c.difficulty, coop, diff, data, tech });
  } catch (err) {
    setScenarioContext(null); // no tech filter of a mission that never started
    throw err;
  }
  world.scenario.silent = isRestoring(); // headless replay of a save: no UI events (the UI reads snapshot() afterwards)
  // Test driver of the mission's `test` block (?autopilot=1): part of the simulation, so the same on every run with this flag
  if (c.autopilot && def.test?.autopilot) world.scenario.startScript(def.test.autopilot, def.test.params ?? {});
}

/**
 * [K1] Console test of a mission: starts it with its autopilot, fast-forwards up to test.maxMinutes and compares the outcome
 * with test.expect. steelMen.missionTest('test_a') → { missionId, outcome, reason, expected, ok, tick, hash }
 */
async function missionTest(id, opts = {}) {
  await startMissionById(id, { ...opts, autopilot: true });
  const sc = world.scenario;
  const test = sc?.def?.test ?? {};
  const seconds = (test.maxMinutes ?? MISSION_TEST_DEFAULT_MINUTES) * SECONDS_PER_MINUTE;
  for (let s = 0; s < seconds && !sc?.outcome; s += MISSION_TEST_STEP_SECONDS) {
    await window.steelMen.ai.fastForward(MISSION_TEST_STEP_SECONDS, { report: false });
  }
  const out = sc?.outcome ?? null;
  const expected = test.expect ?? null;
  return {
    missionId: id, outcome: out?.outcome ?? null, reason: out?.reason ?? null, expected, expectReason: test.expectReason ?? null,
    ok: Boolean(out) && (!expected || out.outcome === expected) && (!test.expectReason || out.reason === test.expectReason),
    tick: world.tick, hash: world.stateHash(),
  };
}
const MISSION_TEST_DEFAULT_MINUTES = 20; // test block without maxMinutes
const MISSION_TEST_STEP_SECONDS = 10;    // fast-forward chunk between outcome checks
const SECONDS_PER_MINUTE = 60;
window.steelMen.missionTest = missionTest;

/**
 * [K2] In-game campaign layer of the running mission (src/ui/campaign/CampaignHud.js). Retry / next mission / menu reload the
 * page like the solo restart (startGame does not tear down a running match): the settings travel in sessionStorage.
 */
async function setupCampaignHud(c) {
  const { CampaignHud } = await import('./ui/campaign/CampaignHud.js');
  const { setOrder } = await import('./core/CampaignProgress.js');
  const info = world.scenario.data?.campaignInfo ?? null; // the campaign file even when the scenario ignores it (debug campaign)
  const missions = info?.missions ?? [];
  if (c.campaignId && missions.length) setOrder(c.campaignId, missions.map((m) => m.id)); // progress index without the menu (?mission=, retry, next)
  const index = missions.findIndex((m) => m.id === c.missionId);
  const next = index >= 0 ? missions.slice(index + 1).find((m) => m.file) ?? null : null;
  // Throws when it cannot go on: MissionEnd then enables its buttons again
  const relaunch = (s) => {
    sessionStorage.setItem(RESTART_KEY, JSON.stringify({ ...s, seed: randomSeed() }));
    window.location.reload();
  };
  campaignHud = new CampaignHud({
    scenario: world.scenario, team: () => localTeam(),
    scene, // [K7] evacuation pod of a wounded co-op hero
    minimap, // [C1-4] objective markers on the minimap
    coop: coopMatch ? { session: coopMatch.session, localTeam: localTeam() } : null, // [K7] Next / Retry go through the session (reload + rejoin)
    campaign: { campaignId: c.campaignId, missionId: c.missionId, difficulty: c.difficulty, nextMissionId: next?.id ?? null },
    onRetry: () => relaunch({ campaign: { ...c } }),
    onNext: async (id) => {
      const { loadMissionJson } = await import('./game/scenario/MissionLoader.js');
      const mission = await loadMissionJson(id);
      if (!mission) throw new Error(`mission ${id} not found`);
      relaunch({ campaign: { ...c, missionId: mission.id ?? id, mission, autopilot: false } });
    },
    onMenu: () => {
      try { sessionStorage.setItem(CAMPAIGN_MENU_KEY, JSON.stringify({ campaignId: c.campaignId, missionId: c.missionId })); } catch { /* the plain menu opens */ }
      if (coopMatch && net?.canEndMatch) { net.endMatch(); return; } // [K7] co-op host: the partner gets the notice too (onEnded → reload)
      window.location.reload();
    },
    onCameraLook: (p) => cameraKeys.focus(p),
    submit: (cmd) => commandBus.submit(cmd),
  });
  // [UPR2b] tutorial guide (docs/notes/upr2b-tutorial-coach.md); only for a mission started with its tutorial on
  if (!world.scenario?.tutorial) return;
  const [{ TutorialCoach }, { TutorialMarkers }] = await Promise.all([
    import('./ui/campaign/TutorialCoach.js'), import('./ui/campaign/TutorialMarkers.js')]);
  tutorialCoach = new TutorialCoach({
    world, input, commandBus, hud: campaignHud,
    markers: new TutorialMarkers({ scene, camera, minimap, world }),
    team: () => localTeam(), role: coopMatch?.role ?? null, getStats: () => game.match?.stats ?? null,
  });
  window.steelMen.tutorialCoach = tutorialCoach;
}

/** [K5] mechanics HUD / effects / cutscene (src/ui/campaign/k5Ui.js); does nothing without world.scenario.k5 / k5cine */
async function setupK5Ui() {
  const { attachK5Ui } = await import('./ui/campaign/k5Ui.js');
  k5Ui = attachK5Ui({ world, scene, camera, cameraCtl: { controls, keys: cameraKeys, edgeScroll }, hudRoot: document.body, commandBus, localTeam: () => localTeam(), minimap, voice: campaignHud?.voice ?? null }); // [M05] voice: intro dubbing
}

/** [M05] The mission has a pre-start intro (mission JSON `intro`, src/ui/campaign/MissionIntro.js) and the match is fresh at tick 0 */
function hasMissionIntro() {
  return (k5Ui?.introSeconds ?? 0) > 0 && world.tick === 0 && !isRestoring() && worldVisible;
}

/** [K10] VORTEX / COUNT UI (src/ui/campaign/k10/k10Ui.js); no-op without sc.k10count / sc.k5 */
async function setupK10Ui() {
  const { attachK10Ui } = await import('./ui/campaign/k10/k10Ui.js');
  k10Ui = attachK10Ui({ world, scene, camera, hudRoot: document.body, canvas: renderer.domElement, localTeam: () => localTeam() });
}

/** [K8] ARTY circles, shield bubble, flooded footbridge (src/ui/campaign/k8/k8Ui.js); no-op without world.scenario */
async function setupK8Ui() {
  const { attachK8Ui } = await import('./ui/campaign/k8/k8Ui.js');
  k8Ui = attachK8Ui({ world, scene, camera, hudRoot: document.body, commandBus, localTeam: () => localTeam() });
}

/** [K1] Starts a campaign mission without the menu: ?mission=<id>[&campaign=<cid>][&difficulty=easy|normal|hard][&coop=1][&autopilot=1], console steelMen.startMission(id, opts) */
async function startMissionById(id, opts = {}) {
  const { loadMissionJson } = await import('./game/scenario/MissionLoader.js');
  const mission = await loadMissionJson(id);
  const s = { campaign: {
    campaignId: opts.campaign ?? null, missionId: mission?.id ?? id, mission,
    difficulty: opts.difficulty ?? 'normal', coop: Boolean(opts.coop), autopilot: Boolean(opts.autopilot),
    tutorial: Boolean(opts.tutorial), // [UPR2b] ?tutorial=1
  } };
  lastSoloSettings = s;
  world.paused = false;
  return startGame(s);
}
window.steelMen.startMission = startMissionById;
window.steelMen.solar = (c, m) => SolarInterlude.debugPlay(c, m); // [SOL1] steelMen.solar('mercury', 'M05')
window.steelMen.prologue = () => SolarPrologue.debugPlay(); // [PRO1]
const urlMissionId = () => new URLSearchParams(window.location.search).get('mission');
// [K2] debug: ?testCampaign=1 lists the test missions as a campaign in the menu (menu → briefing → mission → end → progress)
if (new URLSearchParams(window.location.search).get('testCampaign') === '1') SCENARIO.campaigns = [...SCENARIO.campaigns, ...SCENARIO.debugCampaigns];

/**
 * Test scene (development only: ?test=1 or steelMen.startTestScene()): robot production buildings of seat 0, two
 * crewed robots + a spare crew of seat 0 and a crewed enemy squad. Not part of a normal start (start sets).
 */
async function startTestScene() {
  const RACE = game.playerRace;
  const enemyRace = game.enemyRace;
  try {
    // Test units of seat 0 (PLAYER_TEAM) and the enemy seat; added in a fixed order (loadThenAdd)
    const catalog = await loadPartCatalog();
    await loadStats();
    await loadThenAdd(testStructureJobs(PLAYER_TEAM, RACE, spawnBase));
    const myLoadouts = startLoadouts(RACE, catalog).player;
    const enemyLoadouts = startLoadouts(enemyRace, catalog).enemy;
    const [mechs] = await Promise.all([
      loadThenAdd(myLoadouts.map((l) => ({
        load: () => new ModularMech(l, { race: RACE, team: PLAYER_TEAM }).load(),
        add: (mech) => {
          mech.name = t('unit.mechName', { n: spawnCount + 1, race: raceName(RACE) });
          const { x, z } = nextSpawn();
          return world.addMech(mech, x, z, spawnBase.yaw); // facing the enemy (−Z)
        },
      }))),
    ]);

    // Crews: robots 1 and 2 are manned, the third crew waits at the training area
    const crews = await loadThenAdd([0, 1, 2].map((i) => ({
      load: () => new Crew(RACE, { name: t('unit.crewName', { n: i + 1, race: raceName(RACE) }), nameIndex: i + 1, team: PLAYER_TEAM }).load(),
      add: (crew) => { const { x, z, yaw = Math.PI } = nextCrewSpawn(); return world.addCrew(crew, x, z, yaw); },
    })));
    mechs[0].boardCrew(crews[0]);
    mechs[1].boardCrew(crews[1]);
    if (isLocal(mechs[1])) input.select(mechs[1]);
    await loadThenAdd(enemyJobs(enemyRace, enemyLoadouts));
  } catch (err) {
    console.error(err);
    hud.message(t('menu.errorLoading'));
  }
}
window.steelMen.startTestScene = startTestScene;

// [B2] HUD refresh when icons finish: coalesced to one call per animation frame
let hudRefreshQueued = false;
function scheduleHudRefresh() {
  if (hudRefreshQueued) return;
  hudRefreshQueued = true;
  requestAnimationFrame(() => { hudRefreshQueued = false; hud.refresh(); });
}

/** [B2] Unit icons worth prewarming for a faction: crew + vehicles / aircraft it may ever make (research not checked) */
function factionUnitIcons(race) {
  const stats = getStats();
  const races = stats.races ?? {};
  const owned = (id) => {
    const owners = Object.keys(races).filter((key) => races[key].exclusive?.vehicles?.includes(id));
    return owners.length === 0 || owners.includes(race);
  };
  return ['crew', ...Object.keys(stats.vehicles ?? {}).filter((id) => stats.vehicles[id].buildable !== false && owned(id))];
}

/** [B2] Part icons worth prewarming: [{ slot, model }] of the faction's catalog parts (and race-less buildable ones) */
function factionPartIcons(catalog, race) {
  const out = [];
  for (const slot of MECH_SLOTS) {
    for (const p of catalog?.[slot] ?? []) {
      if (p.fusionMaker) continue; // [V2R-W3] fusions: icon on demand (prewarming would load dozens of V2 GLBs at match start)
      if (p.race === race || (p.race === null && partStats(p.path, slot, race).buildable)) out.push({ slot, model: p.path });
    }
  }
  return out;
}

/** In-game UI of a match: build / production / research menus, HUD, match end (the units exist already) */
async function initUi() {
  try {
    const catalog = await loadPartCatalog();
    await loadStats();

    // Construction, building production and paid production (cost / population) – src/ui/BuildMenu.js;
    // everything is produced in buildings, robots in the part factory + assembly bay (RobotProduction).
    // The menus belong to the local player; the units appear through the deterministic spawners.
    const me = localTeam();
    game.buildMenu = new BuildMenu({
      world, input, hud, race: raceOf(me), unlocks: game.unlocks[me],
      placementYaw: () => (game.bases[me] ?? spawnBase).yaw,
    });
    rangeRings?.dispose();
    rangeRings = new RangeRings({ scene, world, input, buildMenu: game.buildMenu }); // [A9-F4a]
    game.robotProduction = new RobotProduction({ buildMenu: game.buildMenu, catalog });
    game.buildMenu.robotProduction = game.robotProduction;
    game.robotProduction.onOpenStock = () => stockWindow.open(); // [F1] button in the part factory / assembly bay panels
    stockWindow.setMatch(world);
    game.buildMenu.researchView = new ResearchView({ buildMenu: game.buildMenu, research: world.research });
    hud.start({ race: raceOf(me), buildMenu: game.buildMenu });
    // Building icons (IconRenderer): started only now (world ready); the previous match's cache / renderer is freed first
    initIconRenderer();
    onIconReady(scheduleHudRefresh); // [B2] many icons finish per frame: one HUD refresh per frame
    prewarmBuildingIcons(game.buildMenu.buildableStructures(),raceOf(me), TEAMS[me].color);
    prewarmUnitIcons(factionUnitIcons(raceOf(me)), raceOf(me), TEAMS[me].color); // [B2] crew + the faction's vehicles / aircraft
    prewarmPartIcons(factionPartIcons(catalog, raceOf(me)), raceOf(me), TEAMS[me].color); // [B2] robot parts of the faction
    // Match end: victory condition from the menu; checking starts now that the starting units exist
    game.match = new Match(world, { conditionId: game.victory, teamCount: game.playerCount, prebuild: game.prebuild, scenario: world.scenario }); // [N5] seats, [N8] pre-build, [K1] mission outcome
    world.match = game.match; // the surrender command reaches it (matchCommands.js)
    matchUi.setMatch(game.match);
    statsBar.setMatch(game.match);
    diplomacy.setMatch(game.match, world);
    hud.setDiplomacy(diplomacy);
    econAlerts ??= new EconomyAlerts({ economy: null, getTeam: localTeam }); // [D2]
    econAlerts.setEconomy(world.economy);
    econAlerts.setMatch(game.match);
    game.match.begin();
    { const endUi = game.match.onEnd; game.match.onEnd = (r) => { if (r?.scenario?.outcome === 'victory') world.paused = true; /* [C6-freeze] mission won: units stop, defeat keeps running */ stockWindow.setMatch(null); disposeIconRenderer(); if (campaignHud) { k5Ui?.dispose(); k5Ui = null; /* [K5] */ k10Ui?.dispose(); k10Ui = null; /* [K10] */ k8Ui?.dispose(); k8Ui = null; /* [K8] */ campaignHud.showEnd(r); } else endUi?.(r); }; } // [N4] the stock window closes with the match, [K2] a mission ends on its own screen
    if (world.scenario) game.match.onEliminated = null; // [K2] a mission decides its end itself (Match → scenario.defeat), no MatchUi defeat screen
    // [N8] start/end shown in the top banner (not as a long centre message)
    game.match.onPrebuildEnd = () => { prebuildEndedAt = performance.now(); };
    prebuildEndedAt = 0;
  } catch (err) {
    console.error(err);
    hud.message(t('menu.errorLoading'));
  }
}

// ---------- start menu ----------

async function showMenu() {
  loading.show(); // [W6] covers the page start (stats / map previews load) – hidden below once the menu stands
  tester.recoverAbandoned(); // [TM1] games left open by a crash / closed tab are closed as "abandoned" (no-op when none)
  try {
    await loadStats();
    const races = raceList();
    if (races.length === 0) throw new Error('stats.json has no races');
    game.menu = new MainMenu(document.getElementById('menu'), {
      races, teams: TEAMS, onStart: (s) => { lastSoloSettings = s; world.paused = false; return startGame(s); }, // [I1] no frozen game after a console test
      startMission: (c) => { const s = { campaign: c }; lastSoloSettings = s; world.paused = false; return startGame(s); }, // [K2a] campaign menu → briefing → Start
      multiplayer: { createTransport: mp.createTransport, Lobby: mp.Lobby },
      onMultiplayerStart: (info) => startMultiplayer(info).catch((err) => { console.error(err); hud.message(t('menu.errorLoading')); }),
      coop: { // [K7] co-op campaign (CampaignMenu → CoopLobby); the match itself is an ordinary lockstep match with info.coop
        createTransport: mp.createTransport,
        onStart: (info, session) => startMultiplayer(info).catch((err) => { console.error(err); session?.leave?.(); hud.message(t('menu.errorLoading')); }),
      },
      loading,
      saveLoad: saveView, // [J2] "Load game"
    });
    game.fullscreenOffer ??= new FullscreenOffer({ parent: document.body, canShow: () => !document.getElementById('menu').hidden }); // never over a running game // [A5] lives for the page; checks on resize until shown once
    game.fullscreenOffer.check();
    await preloadCssImages(LOADING.cssImages.menuSheets); // [LOADING-CSS] menu / button frames before the loading screen hides
  } catch (err) {
    console.error(err);
    loading.hide();
    hud.message(t('menu.errorLoading'));
    return;
  }
  // [J1] a save chosen during a match: the page was reloaded → restore it now
  try {
    const pending = await takeScheduledRestore();
    if (pending) {
      game.menu.show(false);
      loading.show(); loading.setTitle(t('save.restoring.title')); loading.setRestore({ ratio: 0 });
      try {
        await saveGame.restore(pending, { onProgress: (r) => loading.setRestore({ ratio: r }) });
        loading.hide();
        onSaveRestored();
      } catch (err) {
        console.error(err);
        // a half-replayed match stays on the page → reload into a clean menu and tell the player there
        try { sessionStorage.setItem(RESTORE_ERROR_KEY, restoreErrorText(err)); } catch { /* the message is lost, the reload still helps */ }
        window.location.reload();
      }
      return;
    }
    const restoreError = sessionStorage.getItem(RESTORE_ERROR_KEY);
    if (restoreError) { sessionStorage.removeItem(RESTORE_ERROR_KEY); hud.message(restoreError); }
  } catch (err) { console.error(err); }
  // [W5c] solo restart: the page was reloaded with the last settings (new seed) → start straight away
  try {
    const raw = sessionStorage.getItem(RESTART_KEY);
    if (raw) {
      sessionStorage.removeItem(RESTART_KEY);
      const s = JSON.parse(raw);
      lastSoloSettings = s;
      game.menu.show(false);
      try { await startGame(s); } finally { loading.hide(); } // the loading screen stays up from the page start
    } else if (pendingBenchmark()) { // [GFX3] a graphics test is running: this page is one of its runs
      await runBenchmarkPage();
    } else if (urlMissionId()) { // [K1] debug: ?mission=<id>
      const p = new URLSearchParams(window.location.search);
      game.menu.show(false);
      try {
        await startMissionById(urlMissionId(), {
          campaign: p.get('campaign'), difficulty: p.get('difficulty') ?? undefined, coop: p.get('coop') === '1', autopilot: p.get('autopilot') === '1',
          tutorial: p.get('tutorial') === '1', // [UPR2b]
        });
      } finally { loading.hide(); }
    } else {
      const coopResume = mp.CoopSession.pendingResume(); // [K7] co-op Next / Retry: both tabs reloaded → rejoin the same co-op lobby
      const back = coopResume ? null : sessionStorage.getItem(CAMPAIGN_MENU_KEY); // [K2] mission end → To menu: the mission map of the campaign just played
      if (coopResume) {
        try {
          const { openCoopResume } = await import('./ui/campaign/CoopLobby.js');
          openCoopResume(game.menu, coopResume);
        } catch (err) { console.error(err); mp.CoopSession.clearResume(); game.menu.show('campaign'); }
      } else if (back) {
        sessionStorage.removeItem(CAMPAIGN_MENU_KEY);
        let at = null;
        try { at = JSON.parse(back); } catch { /* older value: plain campaign screen */ }
        if (at?.campaignId && game.menu.openCampaign) game.menu.openCampaign(at.campaignId, at.missionId);
        else game.menu.show('campaign');
      }
      loading.hide();
      if (!coopResume && !back) { // [GFX3] result of a graphics test just finished, otherwise the one-off offer
        const outcome = pendingBenchmarkResult();
        if (outcome) { if (await presentBenchmarkOutcome(outcome)) window.location.reload(); } // applied → a new renderer takes the MSAA of the preset
        else await offerBenchmarkIfDue();
      }
    }
  } catch (err) { console.error(err); loading.hide(); }
}

/** [GFX3] One run of the graphics test (one preset per page load): calibrate the monitor → load the fixed battle → warm up → measure → reload */
async function runBenchmarkPage() {
  const pending = pendingBenchmark();
  game.menu.show(false);
  setBenchmarkReload(() => { disposeIconRenderer(); disposeAudio(); window.location.reload(); }); // like quit: free the icon renderer and audio first
  Object.assign(benchmarkInfo, { preset: pending.preset, index: pending.index, total: pending.total });
  benchmarkPanel = new BenchmarkPanel({ onCancel: () => abortBenchmark('cancel'), onHidden: () => abortBenchmark('hidden') });
  try {
    await startBenchmarkRun(); // resolves after the monitor calibration (the main loop feeds noteBenchmarkFrame)
    benchmarkScene = new BenchmarkScene({ world, game, commandBus, camera, controls, startGame });
    await benchmarkScene.start(); // match + armies + orders, still paused
    loading.hide();
    benchmarkScene.go();
    benchmarkSceneReady();
  } catch (err) { console.error(err); loading.hide(); abortBenchmark('error'); }
}

// ---------- multiplayer: lockstep over src/net (docs/MULTIPLAYER.md) ----------

let net = null; // Lockstep during a multiplayer match, otherwise null
let coopMatch = null; // [K7] info.coop of the running co-op campaign match ({ role, session, campaign, … } + aiTeams), otherwise null
let netChannel = null;
let chat = null;    // [N11] Chat + ChatBox during a multiplayer match
let chatBox = null;

/** The local player's auto-assist wish (profile) as a simulation command */
function submitAutoAssist() {
  const on = fixedPlayerOptions ? true : (getSettings().ui?.autoAssist ?? true); // [K1] determinism harness: default, not the profile
  commandBus.submit({ type: 'setAutoAssist', team: localTeam(), on });
}
let fixedPlayerOptions = false; // [K1] settings.fixedPlayerOptions (steelMen.det): options at their defaults, profile ignored

/** [P2711-W1] The local player's simulation options (profile) as commands – same timing rules as submitAutoAssist */
let playerOptionsSent = null; // JSON of the values last submitted in this match (a settings change re-sends only on a difference)
function playerOptionValues() {
  const s = fixedPlayerOptions ? {} : getSettings();
  return PLAYER_OPTIONS.keys.map((key) => {
    const v = PLAYER_OPTIONS.settingsPath[key].split('.').reduce((o, k) => o?.[k], s);
    return [key, typeof v === 'boolean' ? v : PLAYER_OPTIONS.defaults[key]];
  });
}
function submitPlayerOptions() {
  const values = playerOptionValues();
  playerOptionsSent = JSON.stringify(values);
  for (const [key, value] of values) commandBus.submit({ type: PLAYER_OPTIONS.commandType, team: localTeam(), key, value });
}
// A change in Settings during a running match (own seat; in multiplayer only after net.start(), see submitAutoAssist)
onSettingsChange((s, patch) => {
  if (!patch?.ui || !simRunning || playerOptionsSent === null || !Number.isInteger(localTeam()) || localTeam() < 0) return;
  if (JSON.stringify(playerOptionValues()) !== playerOptionsSent) submitPlayerOptions();
});

/**
 * [A2-net] Continued saved match: replay to tick T (no live AI), compare hashes with everybody, then the host runs the
 * AI of every seat that is AI now (original AI and seats taken over from a human continue the base they find, A2-ai).
 * Returns false when the match must not go on (error dialog → reload, or the host ended it).
 */
async function continueSavedMatch(info, coop = null) {
  const lock0 = net;
  const abort = new AbortController();
  const offEnded = lock0.onEnded(() => abort.abort());
  loading.show(); loading.setTitle(t('save.restoring.title')); loading.setRestore({ ratio: 0 });
  try {
    await continueMultiplayer({
      info, signal: abort.signal,
      onProgress: (ev) => {
        loading.setRestore({ ratio: ev.ratio });
        loading.setStatus(t(`lobby.continue.phase.${ev.phase}`));
        if (ev.stalled && lock0.canEndMatch) offerEndMatch();
      },
    });
  } catch (err) {
    offEnded();
    if (net !== lock0 || lock0.status.ended) return false; // onMatchEndedByHost already shows the notice
    console.error(err);
    await choiceDialog({ messageKey: err.key ?? 'net.continue.error.generic', choices: [{ id: 'ok', labelKey: 'save.ok' }], cancelId: 'ok' });
    window.location.reload(); // half-replayed page: back to the menu
    return false;
  }
  offEnded();
  info.continue.save = null; // [A2-net] the replayed save is not needed any more (memory)
  loading.setRestore(null);
  loading.setStatus('');
  // [AID1] continue lobby: AI seats now = info.aiSeats (saved choice or the host's change), resolved from the saved match seed;
  // every client names them in the stats bar (seats now played by humans lose the label)
  if (!coop && game.aiDoctrineOf) {
    game.aiDoctrineOf.fill(null);
    for (const seat of info.aiSeats ?? []) game.aiDoctrineOf[seat.team] = resolveDoctrine(normalizeDoctrineChoice(seat.doctrine), game.seed, seat.team);
  }
  if (info.selfId === info.hostId) {
    // [K7] co-op: the lobby has no AI seats – the AI sides of the mission (fullBase / fortress / ally) come back like at the mission start
    const aiSeats = coop ? coop.lockstep.aiTeams.map((team) => ({ team, difficulty: game.aiDifficulty?.[team] ?? null })) : (info.aiSeats ?? []);
    for (const seat of aiSeats) {
      const doctrine = coop ? undefined : game.aiDoctrineOf?.[seat.team] ?? undefined; // [AID1]
      createAi({
        world, commandBus, team: seat.team, race: game.races[seat.team],
        doctrine,
        difficulty: seat.difficulty ?? AIMENU.defaultDifficulty,
        unlocks: game.unlocks[seat.team], allies: alliesOf(seat.team), resumed: true,
      });
    }
  }
  return true;
}

/** [A2-net] Host: the match / continue replay is stuck – end it for everybody? (no automatic end) */
let endOfferOpen = false;
async function offerEndMatch() {
  if (endOfferOpen || !net?.canEndMatch) return;
  endOfferOpen = true;
  const lock = net;
  const coopSave = Boolean(coopMatch && world.scenario && saveGame.canSave()); // [K7] co-op: the partner left → save the co-op game and quit (K7 decision 3); not after the mission end
  const id = await choiceDialog({
    messageKey: coopSave ? 'coop.stall.offer' : 'net.stall.offer',
    choices: [{ id: 'wait', labelKey: 'net.stall.wait' },
      ...(coopSave ? [{ id: 'saveQuit', labelKey: 'coop.stall.saveQuit' }] : []),
      { id: 'end', labelKey: 'net.stall.end', danger: true }],
    cancelId: 'wait', defaultId: 'wait',
  });
  endOfferOpen = false;
  if (id === 'saveQuit' && net === lock) {
    try {
      const id = coopMatch?.campaign?.missionId ?? '';
      const key = world.scenario?.mission?.titleKey ?? `mission.${id}.title`; // the briefing builds the same key
      const mission = t(key) !== key ? t(key) : id;
      await saveStore.put(await saveGame.buildSave(t('coop.save.name', { mission })));
    } catch (err) { console.error(err); hud.message(t('menu.errorLoading')); return; } // nothing saved: the match stays, the offer comes again
    lock.endMatch();
  } else if (id === 'end' && net === lock) lock.endMatch();
}

/** [A2-net] The host ended the match (or we did): notice, then back to the menu */
async function onMatchEndedByHost(e) {
  await choiceDialog({ messageKey: e?.self ? 'net.ended.self' : 'net.ended.byHost', choices: [{ id: 'ok', labelKey: 'save.ok' }], cancelId: 'ok' });
  window.location.reload();
}

function stopNet() {
  chatBox?.dispose(); chat?.dispose(); chatBox = null; chat = null; // [N11]
  net?.stop();
  netChannel?.leave();
  net = null;
  netChannel = null;
  coopMatch = null; // [K7] a later solo start must not see the old co-op session
  window.steelMen.net = null;
}

/** lobby.onStart → same world on every client: seed and seats from the host, then the lockstep starts ticking */
async function startMultiplayer(info) {
  stopNet();
  // [K7] co-op campaign: players / localTeam / aiTeams of the mission sides instead of lobby seats 0/1 (docs/notes/k7-net.md)
  let coop = null;
  coopMatch = null;
  if (info.coop) {
    try { coop = mp.coopMatchInfo(info, await mp.loadCoopDef(info.coop.campaign.mission)); } catch (err) {
      console.error(err); hud.message(t('coop.error.mission')); window.location.reload(); return;
    }
    coopMatch = { ...info.coop, aiTeams: coop.lockstep.aiTeams };
  }
  const races = raceList();
  const s = info.settings ?? {};
  // [N5] Seats in the match: the open ones (seat.open !== false). The lobby has already packed them, so their
  // team numbers are 0..playerCount-1 and match info.localTeam / info.players. A lobby without `open` flags and
  // without settings.playerCount (older lobby) keeps the 2 seats of before.
  const inMatch = info.seats.filter((seat) => seat && seat.open !== false).sort((a, b) => a.team - b.team);
  const hasOpenFlags = info.seats.some((seat) => seat && 'open' in seat);
  const playerCount = clampPlayerCount(s.playerCount ?? (hasOpenFlags ? inMatch.length : undefined));
  const byTeam = Array.from({ length: playerCount }, (_, team) => inMatch.find((seat) => seat.team === team) ?? inMatch[team] ?? {});
  const alliances = s.alliances ?? (byTeam.every((seat) => Number.isInteger(seat.alliance)) ? byTeam.map((seat) => seat.alliance) : undefined);
  // Created right away: it listens from now on, so turns arriving while the map loads are kept
  net = new mp.Lockstep(coop
    ? { channel: info.channel, world, commandBus, ...coop.lockstep } // [K7] mission teams, dropPolicy 'never', startTick
    : {
      channel: info.channel, world, commandBus, players: info.players, localTeam: info.localTeam, hostId: info.hostId,
      aiTeams: byTeam.map((seat, team) => (seat.controller === 'ai' ? team : -1)).filter((team) => team >= 0), // [MP-LEAVE] they idle with the host when it leaves
      startTick: info.continue ? info.continue.tick : 0, // [A2-net] continued match: the lockstep goes on after the saved tick
    });
  netChannel = info.channel;
  window.steelMen.net = net;
  net.onStallLong(() => { if (net?.canEndMatch) offerEndMatch(); }); // [A2-net] stuck for NET_CONTINUE.stallOfferMs: ask the host
  net.onEnded((e) => onMatchEndedByHost(e)); // [A2-net] everybody leaves to the menu
  // [N11] text chat next to the lockstep (same channel, topic 'chat', outside the simulation)
  chat = new Chat({ channel: info.channel, players: coop ? coop.lockstep.players : info.players, localTeam: coop ? coop.lockstep.localTeam : info.localTeam, isAlly: areAllies }); // [K7]
  chatBox = new ChatBox({ chat, t, getColor: (team) => TEAMS[team]?.color });
  world.paused = false; // [I1] no frozen game after a console test
  if (info.continue) {
    if (coop) info.avatarImgs = coop.settings.avatarImgs ?? info.avatarImgs; // [K7] avatars by mission team, not lobby seat 0/1
    if (!(await continueSavedMatch(info, coop))) return; // [A2-net] replayed to tick T (or failed / ended: the page reloads)
  } else if (coop) await startGame(coop.settings); // [K7] the mission derives races / colours / seats (applyCoopSeats in startGame)
  else await startGame({
    multiplayer: true,
    map: s.map, startPicks: s.startPicks, // [MAPS] from the host's start message (startPicks keyed by packed team)
    playerCount, alliances, // [N5] the same on every client (from the host's start message)
    races: byTeam.map((seat) => seat.race ?? races[0].key),
    colors: byTeam.map((seat, team) => seat.color ?? TEAMS[team].color),
    seats: byTeam.map((seat) => (seat.playerId === info.selfId ? 'human' : seat.controller === 'human' ? 'remote' : seat.controller ?? 'ai')),
    friendlyFire: s.friendlyFire, fogOfWar: s.fogOfWar, victory: s.victory,
    superweapons: s.superweapons, energyCap: s.energyCap, populationCap: s.populationCap, oreMultiplier: s.oreMultiplier, startMultiplier: s.startMultiplier, startResearch: s.startResearch, speed: s.speed, prebuild: s.prebuild,
    startSet: s.startSet, // [N15] the host's start set (validated in startGame)
    aiDifficulty: byTeam.map((seat) => (seat.controller === 'ai' ? seat.difficulty ?? null : null)),
    aiDoctrine: byTeam.map((seat) => (seat.controller === 'ai' ? normalizeDoctrineChoice(seat.doctrine) : null)), // [AID1] choice; resolved in startGame
    aiNames: byTeam.map((seat) => seat.aiName ?? null), avatars: byTeam.map((seat) => seat.avatar ?? null), // [N6] from the host
    avatarImgs: byTeam.map((_, team) => info.avatarImgs?.[team] ?? ''), // [UISMALL] thumbnails of the humans (lobby presence)
    isHost: info.selfId === info.hostId, // AI seats run only on the host; their commands travel like a player's
    seed: info.seed,
    localTeam: info.localTeam ?? PLAYER_TEAM, // spectators are not supported yet
  });
  // [W6] barrier: every human finishes loading before tick 0 (timeout / disconnect: the match goes on, the drop rules apply)
  const lock = net;
  if (lock) {
    loading.step('players');
    const nameOf = (tm) => lock.nameOf(tm) || t('lobby.seat', { n: tm + 1 });
    const names = (teams) => teams.map(nameOf).join(', ');
    // [LOADING-MP] player list on the loading screen: loading / loaded / continued / left (docs/notes/loading-mp-continue.md)
    const unsubStates = lock.onLoadingStates((list) => loading.setPlayers(list.map((p) => ({
      name: nameOf(p.team), state: p.state, self: p.self, color: TEAMS[p.team]?.color,
    }))));
    simRunning = false; // no tick runs while we wait (the first empty turns must not be played before net.start())
    let res;
    let cont = null;
    try {
      res = await lock.waitForPlayers({
        onProgress: ({ ready, total }) => loading.setStatus(t('loading.waitingPlayers', { ready, total })),
      });
      if (!res.cancelled && net === lock) {
        loading.setStatus('');
        // [LOADING-MP] own Continue (spectators skip it); automatic after LOADING.multiplayer.autoContinueMs, never after stopNet()
        if (lock.isPlayer) await Promise.race([loading.waitForContinue({ autoMs: LOADING.multiplayer.autoContinueMs }), lock.whenStopped]);
        // [M05] mission intro: this client's Continue goes out only after its intro ended / was skipped, so the barrier
        // below waits until every player is through; meanwhile the last shot shows who is still watching
        const intro = lock.isPlayer && net === lock && hasMissionIntro();
        if (intro) { loading.hide(); await Promise.race([k5Ui.playIntro(), lock.whenStopped]); }
        if (net === lock) {
          cont = await lock.waitForAllContinue({
            extraMs: (k5Ui?.introSeconds ?? 0) * 1000 * LOADING.multiplayer.introTimeoutFactor, // [M05]
            onProgress: ({ ready, total }) => {
              const text = total ? t('loading.waitingContinue', { ready, total }) : '';
              loading.setStatus(text);
              if (intro && text) k5Ui?.holdIntro(t('campaignUi.introWaiting', { ready, total }));
            },
          });
        }
      }
    } finally {
      unsubStates();
      k5Ui?.finishIntro(); // [M05] camera, units and fog back (no-op without an intro)
      simAccumulator = 0;
      simRunning = true; // never leave the simulation frozen, even when the barrier throws
    }
    if (res.cancelled || !cont || cont.cancelled || net !== lock) { simRunning = false; return; } // stopNet() in the meantime
    const left = [...new Set([...res.left, ...cont.left])];
    if (left.length) hud.message(t('loading.playerLeft', { players: names(left) }));
    else if (res.timedOut) hud.message(t('loading.timeout', { players: names(res.missing) }));
    else if (cont.timedOut) hud.message(t('loading.continueTimeout', { players: names(cont.missing) }));
  }
  net?.start(); // after startSimulation: tick 0, empty bus; switches commandBus.schedule to the network
  if (net && (coop ? coop.lockstep.localTeam : info.localTeam) != null) { submitAutoAssist(); submitPlayerOptions(); } // through the lockstep: same tick everywhere
}

/** "Waiting for players" / desync banner (div#net-wait in index.html) */
function updateNetOverlay() {
  const el = document.getElementById('net-wait');
  if (!el) return;
  if (!net) { el.hidden = true; return; }
  const st = net.status;
  const nameOf = (team) => net.nameOf(team) || t('lobby.seat', { n: team + 1 }); // [MP-LEAVE] lobby nickname
  const names = (teams) => teams.map(nameOf).join(', ');
  if (st.desync) {
    el.hidden = false;
    el.textContent = t('net.desync', { tick: st.desync.tick });
  } else if (st.loadStall) {
    el.hidden = false; // [A1-3] a load hangs / failed on this client: the match is held (going on would desync)
    el.textContent = t('net.loadStalled');
  } else if (st.waitingFor.length && st.stalledMs > NET.waitOverlayMs) {
    el.hidden = false;
    const left = st.waitingFor.filter((team) => st.left.includes(team));
    const key = !left.length ? 'net.waiting'
      : left.every((team) => st.leaving.includes(team)) ? 'net.playerLeftDropping' : 'net.playerLeft';
    el.textContent = t(key, { players: names(left.length ? left : st.waitingFor) });
  } else if (st.lastLeft && performance.now() - st.lastLeft.at < NET_LEAVE.noticeMs) {
    el.hidden = false; // [MP-LEAVE] short notice, also in a match that goes on
    el.textContent = t('net.playerLeftShort', { name: nameOf(st.lastLeft.team) });
  } else el.hidden = true;
}

// ---------- HUD: src/ui/Hud.js (panels, grids, selection info, bars above units) ----------


// ---------- loop: fixed-step simulation, rendering every frame ----------
//
// The simulation advances only in ticks of SIM_DT (config SIM.tickRate), whatever the frame rate: commands due
// at the tick run first (CommandBus), then the world, then the match rules. Camera, input, minimap and HUD run
// every frame with the real frame time. Moving objects are drawn between their last two tick poses
// (interpolation below), so motion stays smooth above the tick rate; animation poses (mixers) and effects
// advance inside the ticks because weapon muzzles and projectile hits depend on them.

const SIM_DT = 1 / SIM.tickRate;
let simRunning = false;   // ticks run only during a match (after all starting units exist)
let simAccumulator = 0;   // real time not simulated yet (s)
let startHeld = false;    // [LOADING] solo match: the built match waits for Continue on the loading screen

/** New match: seeds world.rng, restarts the tick counter and the command queue, starts ticking */
const damageSmoke = new DamageSmokeWiring(world);
let bloodStains = null; // [A7] created per match in startSimulation (needs world.fog from loadMap)
let gameSounds = null; // [A6] created per match in startSimulation
let unitSounds = null; // [Z5] created per match in startSimulation
let attackFlash = null; // [C1-1] created per match in startSimulation

function startSimulation(seed) {
  damageSmoke.clear();
  disposeHeroCorpses(); // [HM4] hero corpses of the previous game (they also go by themselves after the death clip)
  bloodStains?.dispose(); bloodStains = new BloodStains(world); window.steelMen.bloodStains = bloodStains; // [A7]
  gameSounds?.dispose(); gameSounds = new GameSounds({ world, match: game.match }); window.steelMen.gameSounds = gameSounds; // [A6], [Z4] match = victory / defeat announcements
  attackFlash?.dispose(); attackFlash = new AttackFlash(); window.steelMen.attackFlash = attackFlash; // [C1-1] red screen edge on attack
  gameSounds.onAttacked = () => attackFlash?.trigger();
  unitSounds?.dispose(); unitSounds = new UnitSounds({ world }); window.steelMen.unitSounds = unitSounds; // [Z5]
  setListenerPosition(controls.target, listenerRight); // [A6] distance falloff measured from the camera target
  setAudibilityTest((x, z) => world.fog?.isPointVisible(x, z) ?? true); // [Z1] sounds in the fog are muffled (disposeAudio clears it)
  world.startSimulation(seed);
  commandBus.reset();
  simAccumulator = 0;
  simRunning = true;
  worldVisible = true; // [W6] from now on the world is drawn
  renderer.domElement.style.visibility = '';
}

function stopSimulation() { simRunning = false; startHeld = false; }

function simTick() {
  const perfT0 = performance.now(); // [A4] UI measurement only
  captureTransforms();
  commandBus.executeTick(world, world.tick + 1); // world.update raises world.tick to the same number
  world.update(SIM_DT);
  hqBeams.update(); // light beam above every main building (visual only)
  damageSmoke.update(); // smoke on hurt units / buildings (visual only)
  bloodStains?.update(SIM_DT); // [A7] blood stains fade (visual only)
  game.match?.update(SIM_DT);
  const perfT1 = performance.now();
  updateAis(world.tick / SIM.tickRate);
  const perfT2 = performance.now();
  perfTickMs = (perfTickMs < 0 ? 0 : perfTickMs) + (perfT2 - perfT0); // whole tick incl. AI, summed over the frame
  perfAiMs = (perfAiMs < 0 ? 0 : perfAiMs) + (perfT2 - perfT1);
  perfTicks++;
  tester.onTick(world.tick); // [TM1] read-only sampling (outside perfTickMs)
}

// --- render interpolation: only the drawn matrices are blended; position / rotation (simulation state) are never
// touched, so how often a client renders cannot change its simulation ---
const lerpState = new WeakMap(); // object -> { p: Vector3, q: Quaternion, tick } = pose before the last tick
const blended = [];               // objects whose matrix was overridden for the current frame
const _lerpP = new THREE.Vector3();
const _lerpQ = new THREE.Quaternion();

/** Root objects that move in the simulation: units and wrecks */
function* movingObjects() {
  yield* world.allUnits;
  for (const w of world.wrecks) yield w.object;
  for (const w of world.salvage) yield w.object;
}

// Before a tick: remember every moving object's pose
function captureTransforms() {
  if (!SIM.interpolate) return;
  const tick = world.tick + 1;
  for (const obj of movingObjects()) {
    let s = lerpState.get(obj);
    if (!s) lerpState.set(obj, s = { p: new THREE.Vector3(), q: new THREE.Quaternion(), tick: -1 });
    s.p.copy(obj.position);
    s.q.copy(obj.quaternion);
    s.tick = tick;
  }
}

// Before rendering: draw each object at alpha (0..1) between its pose before the last tick and now
function applyInterpolation(alpha) {
  blended.length = 0;
  if (!SIM.interpolate || alpha >= 1) return;
  const snap = SIM.interpolationSnapDistance ** 2;
  for (const obj of movingObjects()) {
    const s = lerpState.get(obj);
    // Spawned during the last tick, not captured, or jumped (teleport, crew getting out): draw as it is
    if (!s || s.tick !== world.tick || !obj.matrixAutoUpdate) continue;
    if (s.p.equals(obj.position) && s.q.equals(obj.quaternion)) continue; // did not move
    if (s.p.distanceToSquared(obj.position) > snap) continue;
    _lerpP.lerpVectors(s.p, obj.position, alpha);
    _lerpQ.slerpQuaternions(s.q, obj.quaternion, alpha);
    obj.matrix.compose(_lerpP, _lerpQ, obj.scale);
    obj.matrixAutoUpdate = false;     // renderer keeps our matrix…
    obj.matrixWorldNeedsUpdate = true; // …and recomputes the world matrices of the object and its children
    blended.push(obj);
  }
}

// After rendering: back to normal matrices (World.update recomputes them from the real poses each tick)
function restoreInterpolation() {
  for (const obj of blended) obj.matrixAutoUpdate = true;
  blended.length = 0;
}

// [N8] Pre-build countdown banner (outside the simulation)
const prebuildEl = document.createElement('div');
prebuildEl.className = 'hud-prebuild';
prebuildEl.hidden = true;
document.body.appendChild(prebuildEl);
let prebuildEndedAt = 0; // performance.now() when the phase ended; the banner shows "ended" for a moment
function updatePrebuildBanner() {
  const left = prebuildSecondsLeft(world);
  if (left > 0) {
    prebuildEl.hidden = false;
    prebuildEl.textContent = t('prebuild.countdown', { time: formatGameTime(Math.ceil(left)) });
    prebuildEl.classList.toggle('warn', left <= PREBUILD.warnSeconds);
    prebuildEl.classList.remove('ended');
    return;
  }
  const showEnded = prebuildEndedAt > 0 && performance.now() - prebuildEndedAt < PREBUILD.endedBannerMs;
  prebuildEl.hidden = !showEnded;
  if (!showEnded) return;
  prebuildEl.textContent = t('prebuild.ended');
  prebuildEl.classList.remove('warn');
  prebuildEl.classList.add('ended');
}

// [GFX3] graphics test of this page (GraphicsBenchmark.js): the scene, the panel and the reused info object of the panel (no allocation per frame)
let benchmarkScene = null;
let benchmarkPanel = null;
const benchmarkInfo = { preset: '', index: 0, total: 0, phase: '', leftMs: 0 };
const clock = new THREE.Clock();
let lastSimTime = performance.now();

/**
 * Runs the ticks that are due by real time and returns the render alpha. Called every frame and, in a multiplayer
 * match, by a timer while the tab is hidden (browsers stop animation frames there; the other players would stall).
 */
function advanceSimulation(maxFrameTime, maxSteps) {
  const now = performance.now();
  const dt = Math.min((now - lastSimTime) / 1000, maxFrameTime);
  lastSimTime = now;
  if (!simRunning) return 1;
  if (startHeld) { simAccumulator = 0; return 1; } // [LOADING] waiting for Continue on the loading screen
  if (world.paused) { simAccumulator = 0; return 1; } // [I1] a console harness ticks by itself (steelMen.det, ai.fastForward)
  if (matchUi.pausesSimulation) { simAccumulator = 0; return 1; } // single player: the open game menu pauses
  simAccumulator += dt * gameSpeed.value; // N4: game speed = ticks per real second, SIM_DT unchanged
  let steps = 0;
  // readyForTick: every match waits for a produced unit's model / tracked load (World.spawnDeferred, trackLoad)
  // net.canAdvance: a lockstep match also waits for every player's turn message
  while (simAccumulator >= SIM_DT && steps < maxSteps && !world.paused && world.readyForTick() // [C6-freeze] stop in the tick the mission was won
    && (!net || net.canAdvance(world.tick + 1))) {
    simTick();
    net?.onTick(world.tick);
    simAccumulator -= SIM_DT;
    steps++;
  }
  // Too far behind (slow machine, waiting for a model): drop the backlog instead of racing to catch up later
  if (net?.status.paused) simAccumulator = 0; // multiplayer pause: do not race to catch up after resuming
  simAccumulator = Math.min(simAccumulator, SIM_DT * maxSteps);
  return Math.min(1, simAccumulator / SIM_DT);
}

// No animation frame for a while (hidden or background tab) during a multiplayer match: keep ticking on a timer
let lastFrameTime = performance.now();
setInterval(() => {
  if (net && performance.now() - lastFrameTime > NET.hiddenPumpMs * 2) {
    const restoring = isRestoring();
    if (!restoring) setSoundMuted(true); // [A6] hidden tab: ticks without sound bursts
    try { advanceSimulation(NET.hiddenMaxFrameTime, NET.hiddenMaxSteps); }
    finally { if (!restoring) setSoundMuted(false); }
  }
}, NET.hiddenPumpMs);

renderer.setAnimationLoop((time) => { // time = rAF timestamp (same clock as performance.now, without the callback jitter)
  lastFrameTime = performance.now();
  noteBenchmarkFrame(time); // [GFX3] every rAF of the main loop (same clock as the frame gate); nothing when no graphics test runs
  if (benchmarkPanel) { benchmarkInfo.phase = benchmarkRun.phase; benchmarkInfo.leftMs = benchmarkRun.leftMs; benchmarkPanel.update(benchmarkInfo, time); }
  const alpha = advanceSimulation(SIM.maxFrameTime, SIM.maxStepsPerFrame); // simulation every rAF (real-time accumulator)
  // [SOL1] not under the interlude overlay; [W6] nothing behind the main menu; [J1] no drawing while a save replays
  const drawWorld = worldVisible && !isRestoring() && !isSolarInterludeOpen();
  setRegulationActive(drawWorld); // [GFX2] dynamic resolution / automatic preset measure only while the world is drawn
  if (!frameGate.shouldRender(time)) return; // [GFX1] FPS cap: only drawing waits; [GFX2] rAF time feeds the refresh-rate meter
  const dt = Math.min(clock.getDelta(), SIM.maxFrameTime); // after the gate → covers the skipped rAFs
  const swHeadless = isRestoring(); // [A9] a replaying save draws no superweapon visuals
  if (swHeadless !== superweaponFxHeadless) superweaponFx.setHeadless(superweaponFxHeadless = swHeadless);
  superweaponFx.update(dt);
  minimap.update(dt);
  campaignHud?.update(dt); // [C1-4] objective markers (world pin + minimap)
  tutorialCoach?.update(dt); // [UPR2b] tutorial steps + markers
  statsBar.update(dt);
  input.cleanSelection();
  cameraKeys.update(dt);
  edgeScroll.update(dt);
  k5Ui?.update(dt); // [K5]
  k10Ui?.update(dt); // [K10]
  k8Ui?.update(dt); // [K8]
  benchmarkScene?.update(time); // [GFX3] the camera flies the fixed path (after every other camera mover)
  controls.update();
  listenerRight.setFromMatrixColumn(camera.matrixWorld, 0); // [A6] stereo pan follows the camera
  if (drawWorld) {
    world.map?.update(dt); // [A8] lava animation (visual time)
    world.mapObjects?.update(dt); // [K11-mapObjects] clips, gates, map-state check
    shieldFx.update(world, dt, alpha); // [AB1] before applyInterpolation: it interpolates mech positions itself
    applyInterpolation(alpha);
    renderer.render(scene, camera);
    restoreInterpolation();
  }
  hud.update(dt);
  gameSounds?.update(dt); // [A6]
  rankPromotion.update(dt); // [UPR1]
  attackFlash?.update(dt); // [C1-1]
  unitSounds?.update(dt); // [Z5] before updateLoops
  updateLoops(dt); // [Z1]
  updatePrebuildBanner(); // [N8] pre-build countdown
  econAlerts?.update();   // [D2] below the pre-build banner
  swWarnings.update(); rangeRings?.update(); // [A9-F4a]
  updateNetOverlay();
  matchUi.update();     // multiplayer pause banner
  rallyMarkers.update(); // rally lines of the selected own building
  if (perfPanel.visible) { // [A4] performance overlay (F2)
    if (perfLastFrameMs) perfPanel.sample(lastFrameTime - perfLastFrameMs, perfTicks ? perfTickMs / perfTicks : -1, perfTicks ? perfAiMs / perfTicks : -1); // per-tick average of the frame
    if (++perfCountFrames >= A4_UI.perf.countsEveryFrames) {
      perfCountFrames = 0;
      perfPanel.setCounts({ units: world.mechs.length + world.crews.length + world.vehicles.length,
        players: game.match?.teams.length ?? 0, aiTeams: aiTickStats.ais });
    }
  }
  if (!startHeld) tester.onFrame(controls.target.x, controls.target.z, camera.position.distanceTo(controls.target), // [TM1] not while the loading screen holds the start (no player pause)
    world.paused || matchUi.pausesSimulation || Boolean(net?.status?.paused), perfTickMs < 0 ? 0 : perfTickMs, perfTicks);
  perfLastFrameMs = lastFrameTime; perfTickMs = -1; perfAiMs = -1; perfTicks = 0;
});

showMenu();
