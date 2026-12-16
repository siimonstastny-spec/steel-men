// Mech paint (block C136; user 2026-12-15: "aby boti měli random barvy z palety pro obranu, monster hunter a obecně ...
// můžou být random a lidský hráč by si měl vybrat"). The palette itself is data: data/paints.json. Looks only - the
// simulation never reads a colour (src/sim/paint.js only deals palette indices to the bots from the match seed).
// Re-exported by src/config.js: import from there.

/** Data file (path from the project root) */
export const PAINT_DATA = Object.freeze({ file: 'data/paints.json',
  sidesFile: 'data/campaign/sides.json' });   // [C136] colours of the campaign mission sides (src/cosmetics/paints.js)

/** [C136] Campaign side keys of data/campaign/sides.json (= campaignPlan.js group sides; team 0, team 1, bands from team 2) */
export const PAINT_SIDES = Object.freeze({ allies: 'allies', enemies: 'enemies', neutral: 'neutral', firstBandTeam: 2,
  maxPalette: 64, maxMissions: 200 });

/** Shape limits of a paint id (profile, network, data) and of the palette */
export const PAINT_LIMITS = Object.freeze({
  idPattern: /^[a-z0-9_]{1,24}$/,   // paint id (i18n paint.<id>)
  maxColors: 32,                    // colours read from data/paints.json (the sim deals indices below this)
});

// Where the palette paints: src/sim/paint.js PAINT_MATCH_FLAGS (the sim folder imports nothing outside it) - co-op
// (Defense, Monster Hunter), Practice and free for all; every other mode keeps the team colours (friend or foe).

/**
 * Fallback when data/paints.json cannot be read (or before it is loaded): the profile default and its colour = today's
 * team blue (MECH_VIEW.modelTeamColors[0], src/config/arena.js). Keep in step with data/paints.json `default`.
 */
export const PAINT_DEFAULT = Object.freeze({ id: 'blue', color: 0x3a78c8 });

/** Cosmetics screen: the paint row */
export const PAINT_UI = Object.freeze({
  swatchPx: 30,                     // swatch button size
  gapPx: 6,
  borderOn: '3px solid #fff',       // the chosen swatch
  borderOff: '1px solid rgba(255,255,255,0.35)',
});
