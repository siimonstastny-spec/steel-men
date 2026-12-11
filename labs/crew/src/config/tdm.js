// STEEL MEN: Crew - team deathmatch (block C67): view, HUD and respawn screen constants. The rules (reinforcements,
// respawn delay, lift times, bay radius) are balance and live in data/balance.json modes.tdm; the simulation gets them
// from there (src/sim/match.js tdmRules, src/sim/reinforce.js). Re-exported by src/config.js (coordinator).

/** View of the lift ride (src/view/MechsView.js) */
export const TDM_VIEW = {
  // [C68] the ride's depth is BUNKER_VIEW.shaftDepth (src/config/bunker.js, the shaft model of BunkerView)
  // [Arena] the own cockpit shutter is closed during the ride and opens over its last shutterOpenSeconds
  shutterOpenSeconds: 1.2,
};

/** HUD reinforcement bars (src/view/HudReinforce.js) */
export const TDM_HUD = {
  lowReinforcements: 5,      // at or below this the own team's warning line shows (tdm.hud.low)
  blinkSeconds: 0.6,         // a count blinks this long after a loss
  barWidthPx: 120,           // width of one team's bar at full reinforcements
  barHeightPx: 8,
  zIndex: 6,                 // above the cockpit glass, below the pause card
  teamColors: ['#4fc3f7', '#ef5350', '#81c784', '#ffb74d'],   // own team first (index = team; the own team's bar is left)
  ownColor: '#4fc3f7', enemyColor: '#ef5350',
};

/** Respawn screen (src/ui/RespawnScreen.js) */
export const TDM_RESPAWN = {
  zIndex: 30,                // above the HUD (the pause card is 31)
  tickSeconds: 0.25,         // the countdown text refreshes this often (no string per frame)
  repeatSeconds: 0.25,       // a held arrow (keys / stick) steps the tile this often
  stickThreshold: 0.6,       // moveX / turnX beyond this = one step
};
