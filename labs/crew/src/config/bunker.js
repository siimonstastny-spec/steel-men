// STEEL MEN: Crew - look of the team bunkers (block C68, src/view/assets/BunkerView.js). Geometry (walls, floor, ramps,
// roof, barriers, bays) is arena data (data/arenas/<id>.json `bunkers`, prepared by src/sim/barriers.js); this file only
// says how it looks. Re-exported by src/config.js: import it from there.

/** Bunker look (BunkerView, MechsView lift depth) */
export const BUNKER_VIEW = {
  // m a lift shaft reaches below the bunker floor (approved proposal: floor -5, shaft bottom -17). A riding mech starts
  // this deep under the floor (MechsView) - replaces TDM_VIEW.liftDepth of C67 where C68 draws the shafts.
  shaftDepth: 12,
  shaftSegments: 20,          // sides of a shaft tube / rim / platform
  rimWidth: 0.5,              // m: the light ring around a shaft (on the floor)
  rimOpacity: 0.45,           // [QA 2026-12-11: rims too loud on screen] 1 = opaque
  rimLift: 0.03,              // m above the floor (no z-fighting)
  platformShare: 0.92,        // platform radius = bay radius x this
  platformThickness: 0.5,     // m
  holeLift: 0.02,             // m: the stencil quads above the terrain / floor that cut the ground open
  colors: {
    shaft: 0x1b1f24,          // inside of a shaft
    platform: 0x5a6068,
    free: 0x2f9c52,           // rim of a free bay (muted green, QA: the bright one was too loud)
    busy: 0xc86a1c,           // rim of a taken bay (riding, standing, cooldown)
    floor: 0x6f6d68,
    ramp: 0x83807a,
    rail: 0x30343a,
  },
  // look per bunker `style` (data): 0 = blue team's concrete, 1 = red team's armour plates; walls, berm, roof
  styles: [
    { wall: 0x7d8288, berm: 0x7a6e55, roof: 0x5f656b },
    { wall: 0x5d5752, berm: 0x6b6a66, roof: 0x4c4744 },
  ],
  // light barrier: translucent curtain in the team colour (additive), shimmers when GRAPHICS.map glow is on
  barrier: {
    teamColors: [0x3a5ccc, 0xc8302c],   // per team (index = bunker team); others fall back to the last one
    opacity: 0.35,
    shimmerSpeed: 2.2,        // rad/s of the opacity wave (glow on only)
    shimmerShare: 0.25,       // +- share of the opacity
    flashSeconds: 0.35,       // a hit lights the whole curtain up, fading over this
    flashBoost: 2.5,          // colour multiplier at the moment of a hit
    thickness: 0.3,           // m drawn (the simulation's box may be thicker)
    dimRange: 14,             // m: the own team's curtain fades as the own mech comes this near (it walks through)
    dimShare: 0.3,            // colour share of the own curtain with the own mech in it
  },
};
