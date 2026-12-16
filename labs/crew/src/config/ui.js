// Menu / UI constants (src/ui/*, src/main.js)

/** Screens of the main menu (MainMenu.show) */
export const MENU = {
  screens: ['home', 'play', 'battle', 'practice', 'settings', 'credits'],   // [C135] practice = Play -> Practice
  defaultScreen: 'home',
  backScreen: 'home',          // Esc in a sub-screen leads here
  // [C90] Play submenu (user 2026-12-12): Campaign / Solo (= the battle screen) / Multiplayer (= the network game 'net').
  // Back / Esc from Solo and Multiplayer leads to the submenu, from the submenu home (Multiplayer: HANGAR_BACK of config/loadout.js).
  playScreen: 'play',
  playBack: Object.freeze({ battle: 'play', practice: 'play' }),   // [C135] Practice -> Play
  // Items of the submenu in order: data-action of the button, i18n label, enabled (false = "coming soon", cannot be clicked).
  // [C91] 'campaign' opens the campaign screens of MainMenu (New mercenary / campaign map / briefing).
  playItems: Object.freeze([
    Object.freeze({ action: 'campaign', label: 'menu.campaign', enabled: true }),
    Object.freeze({ action: 'solo', label: 'menu.solo', enabled: true }),
    Object.freeze({ action: 'multiplayer', label: 'menu.multiplayer', enabled: true }),
    // [C135] Practice (user 2026-12-15: the last item, after Campaign, Solo, Multiplayer): config/practice.js PRACTICE_MENU
    Object.freeze({ action: 'practice', label: 'menu.practice', enabled: true }),
  ]),
};

export const UI_SCALE = {
  // One-time "turn on full screen" offer: not in fullscreen and the window is smaller than this (a phone browser always is)
  fullscreenOffer: { width: 1280, height: 720 },
};

/** Boot loader (index.html keeps its own inline copy: i18n and config are modules that may be the ones that failed) */
export const BOOT = { maxReloads: 3, reloadDelayMs: 500, sessionKey: 'steelMenCrew.bootAttempts' };

/** Tabs of the Settings screen in display order (i18n: settings.tab.<id>) */
export const SETTINGS_TABS = Object.freeze(['game', 'graphics', 'audio', 'controls', 'keys', 'profile']);   // [C34] profile = transfer code
/** Factor of a 0-1 value shown as a percentage (sliders) */
export const PERCENT_SCALE = 100;

/** In-game Settings (block C11): the Settings screen opened from the pause menu over the running arena (src/game/PauseSettings.js) */
export const INGAME_SETTINGS = Object.freeze({
  hiddenTabs: Object.freeze(['profile']),                // [C34] profile: importing progress in the middle of a match makes no sense
  // [C38] the Game tab shows only these sections over the arena: language stays out (the arena texts are built at mount,
  // a change would show half-and-half); the HUD section applies at once
  gameSections: Object.freeze(['hud']),
  nextStartOptions: Object.freeze(['effectDensity']),    // graphics options that apply only in part at once (hint under them, i18n settings.graphics.adv.<key>.nextStart)
  layoutKeys: Object.freeze(['touchScale', 'leftHanded', 'touchFireButtons']),   // controls that change the touch layout / the HUD side
  zIndex: 32,                                            // above the pause card (BOOT_VIEW.overlayZIndex 31) and the cockpit start overlay
});

/** Forced landscape on touch devices (src/ui/OrientationGuard.js). Lock: fullscreen + screen.orientation.lock (Android only in fullscreen,
 *  iOS cannot lock); fallback: a full-screen "rotate your phone" overlay while the arena runs in portrait (the game is paused). */
export const ORIENTATION = {
  touchMedia: '(pointer: coarse)',        // touch device = the lock / overlay apply
  portraitMedia: '(orientation: portrait)',
  lockMode: 'landscape',                  // screen.orientation.lock() argument
  requestFullscreen: true,                // Play on a touch device also asks for fullscreen (the lock needs it on Android)
};

/** Battle setup screen (Play -> "Battle"; saved as settings.arena = { mode, enemies, difficulty }).
 *  mode -> mountArena settings.arenaMode; enemies + difficulty -> settings.arenaOptions. Values are the ids of balance.modes / balance.ai. */
export const ARENA_MENU = {
  // order = button order (i18n: menu.mode.<id>); [C26] defense = co-op vs. monster waves; [C105] hunter = Monster Hunter
  // [C135] no 'targets' any more: the training is Play -> Practice (a saved 'targets' choice falls back to defaultMode)
  modes: ['duel', 'tdm', 'steelfront', 'defense', 'hunter'],   // [C123] steelfront = Steelfront (next to TDM)
  defaultMode: 'duel',
  enemies: { min: 1, max: 3, default: 2 },     // duel only
  allies: { min: 0, max: 3, default: 3 },      // [C26] defense only: ally bots beside the player
  difficulties: ['easy', 'medium', 'hard'],    // i18n: menu.difficulty.<id>
  defaultDifficulty: 'medium',
  // [C78] Defense match options (user 2026-12-11): check boxes of the battle screen (Defense) and the network lobby (host),
  // remembered in settings.arena (Profile cleanArena; the lobby reads / saves the same values). Default = before any choice.
  // Keys = resolveMatch options (src/sim/match.js) = lobby / start payload fields (src/net/matchSetup.js DEFENSE_OPTION_KEYS).
  // i18n: menu.defense.<key>; deathWipe needs building (greyed out without it).
  defenseOptions: Object.freeze({ defenseBuild: true, defenseDeathWipe: true, defenseRespawnBetweenWaves: true }),
  // [C105] the check boxes Monster Hunter shows (keys of defenseOptions): no building, respawn only between waves is a rule
  hunterOptions: Object.freeze(['defenseDeathWipe']),
  disabledOptionOpacity: 0.45,   // [C78] a check box that cannot be used now (deathWipe without building): dimmed row

};

/**
 * [C78 part B] Defense upgrades in the arena (src/game/UpgradeControl.js, HudDefense upgrade tab): the second tab of the
 * build bar (the same build action cycles closed -> structures -> upgrades -> closed).
 * sounds = data/sounds.json ids played at the own mech (ArenaAudio.playOwn); holdMaxSeconds = the purchase held in the
 * command at most (at least NET_SESSION.cmdRedundancy ticks, until the simulation answers); denySeconds / noticeSeconds =
 * how long a refusal / an "unlocked" or "lost" notice stays in the HUD.
 */
export const DEFENSE_UPGRADE_UI = Object.freeze({
  holdMaxSeconds: 1.5,
  denySeconds: 1.8,
  noticeSeconds: 4,
  sounds: Object.freeze({ open: 'ui.select', buy: 'ui.confirm', deny: 'ui.error', unlocked: 'alert.earcon.info',
    lost: 'alert.earcon.warning' }),
});
