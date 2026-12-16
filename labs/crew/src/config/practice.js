// STEEL MEN: Crew - Practice / Trénink (block C135): constants of the mode that are not balance (balance:
// data/balance.json modes.practice + targets.towerClose; map: data/arenas/practice.json). Import from src/config.js.

/** Range mechs that never attack (src/ai/PracticeBrain.js RangeBrain); turning uses ARENA_AI turnGain / turnInPlaceDeg */
export const PRACTICE_AI = Object.freeze({
  walkThrottle: 0.45,   // share of full speed a walking range mech moves at (a slow, easy target)
  arriveDistance: 3,    // m: a path point this close counts as reached (the next one is the goal)
});

/**
 * Look of the Practice targets (src/view/TargetsView.js): RTS building GLBs that replace the grey zone boxes of a target
 * kind (user 2026-12-16 'vybrat z RTS railgun od země': the Earth railgun turret, RTS OL3 id turretRail). The files are
 * copied by tools/sync-from-rts.ps1 (coordinator) into models/rts/practice/; a missing file = the grey boxes stay. The
 * model is fitted into the kind's TARGET_SHAPES box (as StructuresView: x / z uniform by the base footprint of the
 * non-turning zones, y by the top of all zones); the simulation keeps its hit zones. RTS building contract
 * (../steel-mans/blender/buildings/CONTRACT.md): nodes stage_*, turret, *_LOD1/2, scaffold, debris_*, fx_*.
 */
export const PRACTICE_VIEW = Object.freeze({
  models: Object.freeze({
    dir: 'models/rts/practice/',
    byKind: Object.freeze({ towerClose: 'TurretRailEarth.glb' }),   // balance.targets kind id -> GLB file
  }),
  // nodes never drawn: coarser LODs, the scaffold, the destroyed-state debris, flashes / explosion glows, sockets
  modelSkip: /^(scaffold|debris_|glow_flash|glow_core|glow_blast|icon_view|fx_|status_lamp|muzzle$)/,
  lodPattern: /_LOD\d+$/,
  turretNode: 'turret',     // the head: turns to the target's aimYaw
  modelForwardYaw: 0,       // model yaw of the barrel (0 = -Z = the simulation's yaw 0)
  deadShare: 0.35,          // a destroyed tower: colour x this (it also sinks: ARENA_VIEW.wreckSink)
});

/** Menu (src/ui/MainMenu.js): the Play submenu item and its screen */
export const PRACTICE_MENU = Object.freeze({
  mode: 'practice',     // balance.modes id (= MODE.PRACTICE of src/sim/match.js)
  screen: 'practice',   // MainMenu screen id (config/ui.js MENU.screens, MENU.playBack)
  action: 'practice',   // data-action of the Play submenu item (config/ui.js MENU.playItems)
});
