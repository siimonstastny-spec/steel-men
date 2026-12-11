// STEEL MEN: Crew - configuration. This file only re-exports src/config/<area>.js; import from here, never from the parts.
// Balance numbers live in data/balance.json, not here.
export * from './config/app.js';
export * from './config/arena.js';   // created by block C1 (the file may be missing until C1 lands - see docs/notes/c0-shell.md)
export * from './config/audio.js';
export * from './config/controls.js';
export * from './config/graphics.js';
export * from './config/i18n.js';
export * from './config/keys.js';
export * from './config/profile.js';
export * from './config/touch.js';   // [C3] touch fire gesture + hint
export * from './config/models.js';  // [C2M] RTS model catalog paths, team paint, model quality
export * from './config/net.js';     // [C7] P2P transport, lobby, protocol quantisation
export * from './config/loadout.js'; // [C6] workshop, hangar, missions
export * from './config/boot.js';    // [C9] cockpit systems start (loading) and shutdown
export * from './config/cockpit.js'; // [C10] cockpit parts, screens, own arms
export * from './config/pilots.js';  // [C14] pilot slots, names, pilot screens
export * from './config/progression.js'; // [C15] pilot XP, levels
export * from './config/cosmetics.js'; // [C18] cosmetics (shop, loadout slots, drawing)
export * from './config/achievements.js'; // [C33] achievements (data, facts, toast, screen)
export * from './config/ui.js';
export * from './config/maps.js';    // [C28] big maps: planets, procedural ground, map world, layout checks
export * from './config/tester.js';  // [TM2] tester mode: recording, storage, format constants
export * from './config/anim.js';    // [C57] mech animation (src/anim): data path, view constants, node names, dev pages
export { LENS } from './config/lens.js';            // [C64] curved screen edges (Panini, world only)
export { REAR_VIEW } from './config/rearView.js';   // [C65] rear camera
export * from './config/tdm.js';     // [C67] team deathmatch: lift view, reinforcement HUD, respawn screen
export * from './config/bunker.js';  // [C68] team bunker look (shaft depth, barrier, stencil)
