// Cosmetics (block C18): looks only - the simulation never reads them (no hit zones, no balance). Shared by the pilots of the
// device (profile.cosmetics), worn in loadouts (loadout.cosmetics = { slot: id }), sold in the cosmetics shop.
// The items, slots and the fit per mech model type are data: data/cosmetics.json. Here are only code constants.
// Re-export from src/config.js is the coordinator's job (docs/notes/c18-cosmetics.md); until then modules import this file directly.

/** Project root as a URL (this file sits in src/config/): data and model paths are relative to it, so the lab works too */
export const COSMETICS_ROOT_URL = new URL('../../', import.meta.url).href;

/** Data file (path from the project root) */
export const COSMETICS_DATA = Object.freeze({ file: 'data/cosmetics.json' });

/** Shape limits of everything cosmetic that is stored (profile) or arrives from outside (network, data) */
export const COSMETIC_LIMITS = Object.freeze({
  idPattern: /^[a-z0-9_]{1,32}$/,     // item id (i18n cosmetic.<id>.name)
  slotPattern: /^[A-Za-z]{1,16}$/,    // slot id (head, back, shoulderL, shoulderR ...)
  maxSlots: 8,                        // slots of one loadout (= at most one item per slot)
  maxOwned: 200,                      // ids in profile.cosmetics.owned
  maxItems: 200,                      // items read from data/cosmetics.json
  maxTags: 8,
  maxAmount: 1_000_000,               // price amount
  maxVariants: 16,                    // [C63] variants per mech model type of one item
  maxReplaces: 16,                    // [C63] torso meshes a 'replace' variant may hide
});

/**
 * [C63] How an item is drawn (data/cosmetics.json item / variant `kind`): mount = a piece on a mount point of its slot (fit
 * per model type); shell = a GLB in the coordinates of the torso file, put on the head group as it is (skin shells made on
 * the V2 heads); replace = a shell that also hides the torso meshes named in `replaces` (a remodelled head). First = default.
 */
export const COSMETIC_KINDS = Object.freeze(['mount', 'shell', 'replace']);

/** Currencies of a price: free = get it in the shop at once; premium = real money later (Steam / Google Play), "Soon" for now */
export const COSMETIC_CURRENCY = Object.freeze({ FREE: 'free', PREMIUM: 'premium' });
export const COSMETIC_CURRENCIES = Object.freeze(Object.values(COSMETIC_CURRENCY));

/** Profile section `cosmetics` (Profile.js) */
export const COSMETICS_DEFAULTS = Object.freeze({ owned: Object.freeze([]) });

/** Default fit of an item on a mech model type (data/cosmetics.json fit.<modelType>.<slot> overrides it) */
export const COSMETIC_FIT_DEFAULT = Object.freeze({
  offset: Object.freeze([0, 0, 0]),   // RTS model units, model frame (+Y up, +Z forward like the RTS models)
  scale: 1,
  rotation: Object.freeze([0, 0, 0]), // degrees, model frame
});

/** Screens added to the main menu (data-screen of the section) and where Esc leads from each */
export const COSMETICS_SCREENS = Object.freeze(['cosmetics']);
export const COSMETICS_BACK = Object.freeze({ cosmetics: 'home' });

/** Shop / workshop UI */
export const COSMETICS_UI = Object.freeze({
  filterAll: 'all',                   // slot filter value "every slot"
  messageSeconds: 3,                  // how long an "acquired / equipped" line stays
});

/** Drawing of the cosmetic pieces on mechs (MechModel.setCosmetics, MechsView, WorkshopPreview) */
export const COSMETICS_VIEW = Object.freeze({
  headNodeSuffix: '_Head',            // torso node of the head (V2_Head, see MechV2.js): the head slot sits on top of its bounds
  fallbackHeadShare: 0.22,            // no head node: the head unit = this share of the torso height
  backDepthShare: 0.5,                // back slot: on the back face of the torso, at this share of the torso height
  hideFarBelowEffectScale: 0.5,       // graphics effect scale below this (preset Reduced = 0.2): far mechs show no cosmetics ...
  hideDistance: 45,                   // ... beyond this many metres from the own mech
  // menu preview (WorkshopPreview.setFocus): choosing a piece in the shop / workshop moves the camera to its slot.
  // Heights and distance as shares of the mech height (the head ends at ~1.0, the big ears reach ~1.25).
  // Slots without an entry keep the whole-mech view.
  previewFocus: Object.freeze({
    head: Object.freeze({ lookHeightShare: 1.04, cameraHeightShare: 1.12, distanceFactor: 1.25 }),
    headSkin: Object.freeze({ lookHeightShare: 0.92, cameraHeightShare: 0.98, distanceFactor: 0.75 }),   // [C63] the face
  }),
  previewFocusSpeed: 3.5,             // camera move to / from the focus: share of the way per second (eased)
  // placeholder pieces (until the GLB of the modeller exists; same origin: base centre on top of the head, +Y up, +Z forward).
  // Sizes in head units (1 = the head height of the mech type), colours 0xRRGGBB.
  placeholder: Object.freeze({
    bodyColor: 0xd9dde2,
    teamColor: 0xffffff,              // inner side: material `team` (x the team paint)
    roughness: 0.7,
    metalness: 0.1,
    capSegments: 3,
    radialSegments: 8,
    bunnyEars: Object.freeze({
      spacing: 0.24,                  // half the distance between the two ears
      radius: 0.13,
      depthScale: 0.45,               // ears are flat (z scale of the capsule)
      length: 1.5,                    // straight ear (left), base to tip
      splayDeg: 12,                   // outward tilt of each ear
      lowerLength: 0.8,               // bent ear (right): the lower segment ...
      upperLength: 0.75,              // ... and the upper one, folded ...
      foldDeg: 65,                    // ... forward by this angle
      innerScale: 0.62,               // inner side = the ear shape scaled by this (x / y) ...
      innerForward: 0.035,            // ... and moved forward (head units)
    }),
  }),
});
