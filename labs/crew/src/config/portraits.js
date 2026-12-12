// Pilot portraits (block C87): neutral portraits (no faction colours) of a pilot (any portrait of both genders, changeable at any
// time) and later of the campaign mercenary (gender first, then a portrait). The items are data: data/portraits.json.
// Cosmetic portraits are owned like the mech cosmetics (profile.cosmetics.owned, block C18). Here are only code constants.
// Re-export from src/config.js is the coordinator's job (docs/notes/c87-portraits.md); until then modules import this file directly.

/** Data file (path from the project root) */
export const PORTRAITS_DATA = Object.freeze({ file: 'data/portraits.json' });

/** Project root as a URL (this file sits in src/config/): the data is fetched relative to it, so the lab works too */
export const PORTRAITS_ROOT_URL = new URL('../../', import.meta.url).href;

/**
 * Prefix of an image URL in the page (portraitImageUrl): relative to the document, like every path of the game ('./data/...').
 * Pages one folder deeper (dev/*.html) pass their own base ('../').
 */
export const PORTRAIT_IMAGE_BASE = './';

/** Shape limits of everything portrait that is stored (profile) or arrives from outside (data, network) */
export const PORTRAIT_LIMITS = Object.freeze({
  idPattern: /^[a-z0-9_]{1,32}$/,     // = COSMETIC_LIMITS.idPattern: cosmetic portraits share profile.cosmetics.owned
  imagePattern: /^[A-Za-z0-9_\-/.]+\.(jpg|jpeg|png|webp)$/,
  tagPattern: /^[a-z0-9_-]{1,24}$/,
  maxItems: 200,
  maxTags: 8,
  maxDefaults: 8,                     // entries of data defaults[] (one per pilot slot; PILOT_LIMITS.slots = 2 now)
});

/** Genders of a portrait (the mercenary picks one first: voices) */
export const PORTRAIT_GENDER = Object.freeze({ MALE: 'm', FEMALE: 'f' });
export const PORTRAIT_GENDERS = Object.freeze(Object.values(PORTRAIT_GENDER));

/** Sets: base = always owned; cosmetic = owned through the cosmetics shop (profile.cosmetics.owned); [C91] campaign = earned in
 *  the mercenary campaign (profile.campaign.rewards; item.campaign = the chapter that gives it, CAMPAIGN_PORTRAIT of config/campaign.js) */
export const PORTRAIT_SET = Object.freeze({ BASE: 'base', COSMETIC: 'cosmetic', CAMPAIGN: 'campaign' });
export const PORTRAIT_SETS = Object.freeze(Object.values(PORTRAIT_SET));

/** Codes of a refused setPilotPortrait (i18n portrait.error.<code>) */
export const PORTRAIT_ERROR = Object.freeze({ SLOT: 'slot', UNKNOWN: 'unknown', LOCKED: 'locked' });

/**
 * Frame sizes in CSS px (width; the height follows the 4:5 image: heightShare). Thin border in the Crew menu colours (menu.css
 * .pt-face), never a faction colour.
 */
export const PORTRAIT_VIEW = Object.freeze({
  heightShare: 1.25,                  // 4:5 image: height = width x this
  sizes: Object.freeze({
    card: 56,                         // pilot card (home) and the Pilots screen slots
    head: 26,                         // "pilot · faction" heading of the hangar / workshop / cosmetics
    lobby: 28,                        // a row of the network lobby
    score: 22,                        // a row of the round results (arena overlay)
    picker: 72,                       // a cell of PortraitPicker
    detail: 160,                      // the selected portrait in the cosmetics shop
  }),
});

/** UI of the portraits */
export const PORTRAIT_UI = Object.freeze({
  shopTab: 'portraits',               // cosmetics shop: value of the "Portraits" tab (next to the mech slot tabs)
  filterAll: 'all',                   // PortraitPicker gender filter "both"
});
