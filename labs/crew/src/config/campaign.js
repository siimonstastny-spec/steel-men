// [C91] Mercenary campaign: data file, the shape of the save (profile.campaign), the vocabulary data/campaign.json may use,
// the campaign screens. The code knows no mission / character / chapter id (those live in the data), only kinds of things.
// Re-exported from src/config.js.
import { PORTRAIT_SET } from './portraits.js';

/** Project root as a URL (this file sits in src/config/): the data is fetched relative to it, so the lab works too */
export const CAMPAIGN_ROOT_URL = new URL('../../', import.meta.url).href;

/** Data file (path from the project root) and the newest data version this code reads */
export const CAMPAIGN_DATA = Object.freeze({
  file: 'data/campaign.json',
  version: 1,
  arenaFile: 'data/arenas/{id}.json',             // an arena the data names must exist (checked at load)
  characterImage: 'data/image/characters/{id}.jpg', // image of a character portrait (npc_*; 320 x 400, made by finalize.ps1)
});

/**
 * The save of the mercenary: profile.campaign (src/core/Profile.js, shape src/campaign/save.js). Owned by the device like the
 * cosmetics (block C18): resetting a pilot never touches it; it travels in the transfer code (C34) under `profileKey`.
 */
export const CAMPAIGN_SAVE = Object.freeze({
  profileKey: 'campaign',   // key of the profile and of the transfer data
  version: 1,
  // [C96] keys added after version 1 (a save / transfer code without them is still valid: src/campaign/save.js fills them,
  // Profile.js prepareTransfer does not count them as a change)
  addedKeys: Object.freeze(['difficulty', 'best', 'allHard', 'flags']),   // [C98 parley] flags
});

/**
 * [C96] Campaign difficulty (user 2026-12-12: like the RTS). ids = the choices, easiest first (= the keys of
 * data/balance.json modes.campaign.difficultyRules.choices; i18n campaign.difficulty.<id> / .<id>Hint); default = a new
 * mercenary's and an old save's; hardest = the one the achievement campaign_hard needs on every mission. The save keeps
 * the current choice (profile.campaign.difficulty) and per mission the hardest it was done on (profile.campaign.best).
 */
export const CAMPAIGN_DIFFICULTY = Object.freeze({
  ids: Object.freeze(['easy', 'normal', 'hard']),
  default: 'normal',
  hardest: 'hard',
  // the mark of a done mission on the map (a glyph, not a text: its name comes from i18n as the title)
  marks: Object.freeze({ easy: '★', normal: '★★', hard: '★★★' }),
});

/** Shape limits of the data and of the save */
export const CAMPAIGN_LIMITS = Object.freeze({
  idPattern: /^[a-z][a-z0-9_]{0,31}$/,   // mission, chapter, character, choice, option, ending ids
  keyPattern: /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/,   // objective, variant, condition and effect keys (i18n key parts, camelCase)
  portraitPattern: /^[a-z0-9_]{1,32}$/,  // = PORTRAIT_LIMITS.idPattern (portrait ids, character image ids)
  maxCharacters: 64,
  maxChapters: 16,
  maxMissions: 64,
  maxObjectives: 8,
  maxConditions: 8,
  maxOptions: 4,                         // options of one choice
  maxEffects: 8,                         // effects of one option (one variant)
  maxVariants: 4,                        // variants of one option
  maxAhead: 3,                           // delay + missions of an effect: at most 3 missions ahead (user 2026-12-11)
  effectValue: Object.freeze({ min: -9, max: 9 }),   // range of an effect's strength
  maxSaveEffects: 64,                    // active effects in the save
  maxRewards: 32,                        // portraits earned
  maxSeed: 0xFFFFFFFF,                   // the campaign seed is a uint32
});

/**
 * Keys of a choice's effect (data/campaign.json options[].effects[].key). Block K3 reads them in the mission; until then the
 * map and the briefing only show them (i18n campaign.effect.<key>). flags = keys whose number is not shown (on / off).
 */
export const CAMPAIGN_EFFECT_KEYS = Object.freeze(['allies', 'enemies', 'tanks', 'patrols', 'calm', 'guide', 'intel', 'ally', 'longRoute', 'bossShield']);
export const CAMPAIGN_FLAG_KEYS = Object.freeze(['calm', 'guide', 'intel', 'ally', 'longRoute']);

/** Mission conditions the data may name (descriptive until block K3; i18n campaign.condition.<id>) */
export const CAMPAIGN_CONDITIONS = Object.freeze(['onFoot', 'training', 'damagedMech', 'armDisabled']);

/** State of a mission on the campaign map */
export const CAMPAIGN_MISSION_STATE = Object.freeze({ LOCKED: 'locked', OPEN: 'open', DONE: 'done' });

/** Codes of a refused campaign action (i18n campaign.error.<code>) */
export const CAMPAIGN_ERROR = Object.freeze({
  STARTED: 'started',       // a mercenary exists already
  NOT_STARTED: 'notStarted',
  GENDER: 'gender',
  PORTRAIT: 'portrait',
  UNKNOWN: 'unknown',       // no such mission
  LOCKED: 'locked',         // the mission is not open yet
  CHOICE: 'choice',         // the mission has a choice and none / an unknown option came
  ENDING: 'ending',         // unknown ending option
  DIFFICULTY: 'difficulty', // [C96] unknown difficulty id
});

/**
 * [C91] Portraits earned in the campaign (data/portraits.json set `campaign`, `campaign` = the chapter id whose end gives it or
 * `finale`). Owned through profile.campaign.rewards (never bought); the shop shows them locked with the chapter's name.
 */
export const CAMPAIGN_PORTRAIT = Object.freeze({
  set: PORTRAIT_SET.CAMPAIGN,   // the portrait set (config/portraits.js)
  finale: 'finale',         // `campaign` value of the portrait of the finale (data finale.reward)
  shopState: 'campaign',    // shop card state of a campaign portrait not earned yet (src/cosmetics/shop.js)
  errorCode: 'campaign',    // canAcquirePortrait refusal (i18n cosmetics.error.campaign)
});

/** Menu screens of the campaign (MainMenu opens / closes them with the hangar group) and where Esc / Back leads */
export const CAMPAIGN_SCREENS = Object.freeze(['campaign', 'campaignCreate', 'campaignBriefing', 'campaignResult']);   // [C92] + result
export const CAMPAIGN_BACK = Object.freeze({ campaign: 'play', campaignCreate: 'play', campaignBriefing: 'campaign', campaignResult: 'campaign' });

/** Play submenu: data-action of the Campaign item (config/ui.js MENU.playItems) and the screens it opens */
export const CAMPAIGN_MENU = Object.freeze({ playAction: 'campaign', map: 'campaign', create: 'campaignCreate', briefing: 'campaignBriefing',
  result: 'campaignResult' });   // [C92] the mission result after the arena

/** Campaign screens: portrait frame sizes (px width, PORTRAIT_VIEW.heightShare applies) */
export const CAMPAIGN_VIEW = Object.freeze({
  mercenary: 64,            // the mercenary on the map
  client: 112,              // the client in the briefing
  reward: 48,               // a chapter's reward portrait on the map
});

// ---------------------------------------------------------------- [C92] missions in the arena (block K3)

/**
 * [C92] Playable missions: scripts in data/campaign/missions/<id>.json (format: src/sim/campaignPlan.js, docs/notes/c92-campaign-sim.md),
 * the index lists the missions that have one (the others stay "coming soon" in the briefing). mode = the balance.modes key
 * of the campaign (format 'campaign'); mechPrefix = balance ids of the mission's loadout mechs (+ <mission>_<group>).
 */
export const CAMPAIGN_MISSION = Object.freeze({
  index: 'data/campaign/missions/index.json',
  file: 'data/campaign/missions/{id}.json',
  version: 1,
  mode: 'campaign',
  mechPrefix: 'crew_cmp_',
  fail: Object.freeze(['destroyed', 'objective', 'time', 'script', 'left']),   // = campaignPlan.js FAIL (i18n campaign.fail.<code>)
});

/** [C92] Mission HUD (src/view/HudMission.js): notices, the objective pointer, the radio fallback (until C93's radio is wired) */
export const CAMPAIGN_HUD = Object.freeze({
  noticeSeconds: 3,          // "objective done / failed / new" line
  radioCharSeconds: 0.06,    // fallback subtitle: s per character ...
  radioMinSeconds: 2.5,      // ... at least
  radioMaxSeconds: 8,        // ... at most (a line with its own duration keeps it)
  pointerEdgePx: 46,         // the objective arrow keeps this far from the view's edge
  pointerFrontDeg: 30,       // within this of the view direction the arrow sits on the point (above the horizon line)
  distanceRound: 1,          // m shown rounded to this
  topPx: 74,                 // objective panel below the top edge (CSS px, x the HUD scale)
});

/** [C92] World marker of the active objective (src/view/MissionMarkerView.js): a light column + a ring on the ground */
export const CAMPAIGN_MARKER = Object.freeze({
  color: 0x7fe3ff,
  columnHeight: 60,          // m
  columnRadius: 1.2,         // m, column in the middle of a zone
  unitColumnRadius: 0.6,     // m, a unit target: a thin column stands on the mech
  unitRadius: 3,             // m (no ring is drawn for a unit)
  columnOpacity: 0.28,
  ringOpacity: 0.55,
  ringWidthShare: 0.08,      // ring width as a share of the zone radius
  pulseHz: 0.8,
  pulseShare: 0.35,          // opacity - up to this share
  pulseMinScale: 0.5,        // graphics effectScale below this = no pulse (steady)
  segments: 48,
  groundLift: 0.15,          // m above the ground (no z-fighting)
  nearFadeStart: 14,         // [C98 QA2] m from the column's surface: the camera nearer = the column fades ...
  nearFadeEnd: 3,            // ... and is gone this near (inside, it tinted the whole view)
});

/**
 * [C92] Look of an arena variant (data/campaign.json missions[].variant): fog, background and light only (src/view/ArenaView.js applyVariantLook) - no cost on any graphics level, so no
 * graphics option is needed. The AI sight range of a variant is
 * balance (data/balance.json modes.campaign.variants).
 */
export const CAMPAIGN_VARIANT_LOOK = Object.freeze({
  night: Object.freeze({ fogColor: 0x0b1020, fogNear: 25, fogFar: 170, light: 0.35, sky: 0x0b1020 }),
  storm: Object.freeze({ fogColor: 0x8a5a3c, fogNear: 10, fogFar: 120, light: 0.65, sky: 0x8a5a3c,
    dust: 'storm' }),   // [C99] blowing dust round the camera: CAMPAIGN_DUST[dust] (src/view/StormDustView.js)
});

/**
 * [C99] Blowing dust of a variant (src/view/StormDustView.js): `count` motes (x the graphics effect density, at most `count`;
 * below `minScale` of it none) in a box of +-halfWidth m (x, z) and 0..height m round the camera, carried by `wind` (m/s,
 * world x / y / z) with a `gust` swing (share of the wind, `gustHz`) and their own `jitter` (m/s); `size` m (perspective),
 * `color`, `opacity` (the fog fades them too). Phone: one Points draw call, positions on the CPU (a few hundred).
 */
export const CAMPAIGN_DUST = Object.freeze({
  storm: Object.freeze({
    count: 700, minScale: 0.15, halfWidth: 38, height: 22, size: 0.32,
    wind: Object.freeze([-16, -0.6, 6]), gust: 0.35, gustHz: 0.23, jitter: 1.6,
    color: 0xd4a074, opacity: 0.6,
    texture: 16,   // px of the round mote texture (made in code)
    // [C99 review] the box's floor lies floorShare x height under the camera (the rest of the height above it)
    floorShare: 0.35,
    // [C99 review] each mote's own wobble on top of the wind: angular rates (rad/s) of x / y / z, the phase step between
    // neighbouring motes (rad, golden-ratio share: no two neighbours in step), the vertical wobble as a share of jitter
    wobbleRate: Object.freeze([1.7, 1.3, 1.9]), wobblePhase: 0.618, wobbleY: 0.5,
    renderOrder: 2,   // drawn after the opaque scene (transparent motes)
  }),
});
