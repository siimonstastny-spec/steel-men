// Hangar and workshop (block C6): constants of src/loadout/** and src/ui/Hangar*.js, Workshop*.js. Balance numbers
// (prices, conversion RTS -> Crew) are data: data/loadout.json; part levels: data/progression.json. Here are only code constants.
// [C90] the old missions (data/missions.json, missions.js, HangarMissions.js) and the player tier are gone.
// Re-export from src/config.js is the coordinator's job (docs/notes/c6-workshop.md); until then modules import this file directly.

/** Project root as a URL (this file sits in src/config/): data paths are relative to it, so the lab works too */
export const LOADOUT_ROOT_URL = new URL('../../', import.meta.url).href;

/** Data files (path from the project root) */
export const LOADOUT_DATA = Object.freeze({
  stats: 'data/rts/stats.json',        // RTS parts, races, rules (copied by tools/sync-from-rts.ps1)
  loadout: 'data/loadout.json',        // conversion RTS -> Crew, prices, start state, enemy power
  balance: 'data/balance.json',        // template mech and weapons of the simulation
  models: 'data/models.json',          // which RTS model types exist (mechTypes)
});

/** Slots of a loadout in display order; each takes a part of the RTS section in SLOT_SECTION */
export const LOADOUT_SLOTS = Object.freeze(['legs', 'torso', 'armL', 'armR']);
export const SLOT_SECTION = Object.freeze({ legs: 'legs', torso: 'torso', armL: 'arm', armR: 'arm' });
/** Sections in the RTS data (stats.json parts.<Set>.<section>) */
export const PART_SECTIONS = Object.freeze(['legs', 'torso', 'arm']);

/** Weapon types of the simulation (balance.weapons ids) the RTS weapons are mapped to */
// [C149] + sniper (hitscan single shot, data/balance.json weapons.sniper)
export const WEAPON_TYPES = Object.freeze(['autocannon', 'cannon', 'missiles', 'fist', 'laser', 'sniper']);

/** Ids made by the loadout modules in the simulation data (balance patch) */
export const LOADOUT_IDS = Object.freeze({
  weaponPrefix: 'w_',              // derived weapon of an RTS weapon: w_<Set>
  bashWeapon: 'w_bash',            // weapon of an arm without a weapon (a shield)
  playerMech: 'crew_player',
  enemyMechPrefix: 'crew_enemy_',  // + <key>_<index> (enemyMechId of convert.js: enemy loadouts built from the catalog; none since C90)
  mechPrefix: 'crew_',
});

/** Part id = `${set}.${section}` */
export const PART_ID_SEPARATOR = '.';

/** Player progress saved in the profile (Profile.js, section `progress`) */
export const PROGRESS_LIMITS = Object.freeze({
  saveSlots: 6,                    // saved loadouts ([C66] 3 -> 6; an old profile gets empty slots, see Profile.js cleanProgress)
  maxCredits: 1_000_000,
  maxOwned: 400,                   // ids in `owned`
  maxCount: 1_000_000,             // counters (defense.bestWave)
  idPattern: /^[A-Za-z0-9_.:-]{1,48}$/,
  // [FN1] SHAPE of a faction id (planet ids of data/rts/stats.json races: earth, mars, venus, mercury). Whether the id is known
  // is checked against the data (catalog.factions / factionIds) where it is loaded ([C133] no conversion of old values)
  factionPattern: /^[a-z][a-z0-9_]{0,23}$/,
  namePattern: /^[^<>]{0,24}$/,    // name of a saved slot
  nameMaxLength: 24,               // [C66] maxlength of the name field in the workshop (= the {0,24} of namePattern)
});

export const PROGRESS_DEFAULTS = Object.freeze({
  initialized: false,              // false until the start state (data/loadout.json `start`) is applied
  faction: null,                   // [C14] the pilot's faction (Profile.js keeps it = pilot.faction; ensureStarted uses it)
  credits: 0,
  owned: Object.freeze([]),
  slots: Object.freeze(Array(PROGRESS_LIMITS.saveSlots).fill(null)),
  active: null,
});

/** Outcome of an arena round given to onExit(result) (docs/notes/c6-workshop.md) */
export const ROUND_RESULT = Object.freeze({ NONE: 0, WIN: 1, LOSE: 2 });   // = sim RESULT

/** Screens added to the main menu (data-screen of the sections) and where Esc leads from each */
export const HANGAR_SCREENS = Object.freeze(['hangar', 'workshop', 'net']);   // 'net' = NetScreen (C7, [C90] Play -> Multiplayer), same open / close group
export const HANGAR_BACK = Object.freeze({ hangar: 'home', workshop: 'hangar', net: 'play' });   // [C90] Multiplayer -> the Play menu

/** Workshop UI */
export const WORKSHOP_UI = Object.freeze({
  compareEpsilon: 0.5,             // % change below this counts as "no change" (no green / red)
  statPrecision: 1,                // decimals of the displayed numbers
  percentScale: 100,
  moneyGroupSize: 3,
  messageSeconds: 3,               // how long a "bought / saved" line stays
  touchTargetPx: 44,               // min height of a tap target on a phone (menu.css --ws-touch-target mirrors it)
  landscapeChromePx: 190,          // short screens: height around the parts list (menu.css --ws-chrome mirrors it)
  abilityRound: 10,                // [C83] ability numbers (shield HP, regen, radius, delay) rounded to 1 / this
  missingValue: '–',               // [C83] a factor the RTS data does not give (hover strafeSpeedFactor)
});

/** Mech preview (own small renderer in the hangar / workshop; uses ModelLibrary + MechModel of block C2M) */
export const MECH_PREVIEW = Object.freeze({
  fovDeg: 32,
  near: 0.1,
  far: 200,
  distanceFactor: 2.6,             // camera distance = mech height x this
  cameraHeightShare: 0.55,         // camera / target height as a share of the mech height
  yawStartDeg: 25,
  yawSpeedDegPerSec: 22,           // idle rotation
  dragDegPerPx: 0.6,               // drag with the mouse / finger turns the mech
  armRaiseRad: 0.12,
  swingRad: 0.18,                  // slow idle leg sway
  swingHz: 0.35,
  maxPixelRatio: 2,
  background: 0x000000,
  backgroundAlpha: 0,
  hemiSky: 0xcfe6ff,
  hemiGround: 0x30343a,
  hemiIntensity: 1.1,
  sunColor: 0xffffff,
  sunIntensity: 1.6,
  sunPosition: [3, 6, 4],
  teamColor: 0x3ea6ff,
  teamColorEnemy: 0xc8302c,
  frameMs: 33,                     // preview renders at most ~30 fps (menu, not the game)
});
