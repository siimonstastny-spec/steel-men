// STEEL MEN: Crew - three.js view of the arena. Reads the simulation state (never writes it) and interpolates between
// ticks; the player's own aim (torso twist / pitch) comes from the local prediction (PlayerController), so the view
// turns at once. Draws two layers: the world (+ the upper cockpit frame on the camera), then - over a cleared depth
// buffer - the lower console fixed to the screen. Walk bob, hit shake and recoil move only the world camera.
// Grey boxes for the PoC; the look is tuned at the end of the project.
// Block C10: three passes - world (+ frame with canopy / shutter on the camera), the own arms (viewmodel, following the
// camera, over a cleared depth buffer so walls never cut them), then the console with the instrument screens. Own
// tracers, missiles and laser beams start at the arm's barrel (EffectsView.setOwnMuzzles) and meet the simulation's
// true path within COCKPIT_ARMS.tracerConvergeM.
// Block C39: while the viewport shutter is fully closed the world pass draws only the cockpit (camera children) and the
// lights on a dark background (COCKPIT_SHUTTER.veilColor): no map before / behind a closed shutter, even when the camera
// is not posed yet or a model has no plates. poseCamera() puts the camera in the own cockpit before the first render().
// cockpitReady / shutterSpec tell the boot overlay when the real (closed) cockpit can replace its darkness and which
// opening the loaded cockpit has.
// Block C58: the own arms move by the RTS clips (cockpit/AnimArms.js, the same animator ([C121] MechAnimatorV2) as every other mech) once the
// own mech type and the animation library are loaded; until then (or when that fails) the grey ArmsView. The cabin / camera
// follows the animated torso by settings.controls.cabinMotion (COCKPIT_ARMS.anim.cabinMotion by default).
// Block C64: curved screen edges (settings.controls.lens, LensPass.js): the world (without the cockpit frame) is drawn
// into a target and mapped to the screen by the lens pass ([C73] barrel), then the frame alone (#drawFrameFlat), the arms and the
// console straight over it. Every world point turned into screen px (markers, aim marker) goes through the same mapping.
// Strength 0 = no target, no pass: the frame is drawn with the world as before.
// Block C65: rear view (settings.controls.rearView, RearView.js): order in draw() = world (straight or C64-curved) + frame
// -> rear pass (own target, straight, no shadow update, cockpit hidden; every N-th frame) + its picture -> arms -> console.
// Off = no RearView at all.

import * as THREE from 'three';
import { approach, clamp, clampAngleAround, lerp, lerpAngle, angleDiff, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { eyePosition, twistLimit, lieOf } from '../sim/mech.js';   // [C109] twistLimit / lieOf: knocked down
import { torsoToWorld, aimSway, aimPoint, createAim } from '../sim/aim.js';   // [C113] aimSway: a roar's sway of the view; [C149] aimPoint: own sniper trace on a client
import { EV, EV_FLAG, SURFACE } from '../sim/events.js';   // [C68] SURFACE: barrier flashes
import { AUX_KIND } from '../sim/auxWeapons.js';   // [C85] slot weapon events
import { isShotRay } from '../sim/shotRay.js';   // [C149] sniper shot: its trace on FIRE
import { TEAM } from '../sim/world.js';
import { castSegment, createHit } from '../sim/raycast.js';
import { Rng } from '../sim/Rng.js';
import { PHASE } from '../sim/ArenaSim.js';   // [C21] round over: draw the frozen state still
import { TargetsView } from './TargetsView.js';
import { EffectsView } from './EffectsView.js';
import { MechsView } from './MechsView.js';
import { isArmBroken } from './armState.js';   // [C60] Defense broken-arm rule of the look
import { CockpitFrame } from './CockpitFrame.js';
import { CockpitConsole } from './CockpitConsole.js';
import { MapObjectModels, rectFromBox } from './assets/MapObjectModels.js';
// [C28] big maps (data/arenas/<id>.json with `planet` + pieces / ground): planet look, ground, RTS buildings
import { MapWorld, loadMapData } from './assets/MapWorld.js';
import { WaterView } from './WaterView.js';   // [C106] water round an island
import { resolveMapEnvironment } from './assets/mapLayout.js';   // [C106] the island's sun direction for the glint
import { MAP_PLANETS, MAP_SETTINGS } from '../config.js';   // [C106]
import { mapGraphics } from '../core/Graphics.js';   // [C106] water detail tier
import { BunkerView } from './assets/BunkerView.js';   // [C68] team bunkers
import { groundAt } from '../sim/barriers.js';   // [C68] wreck sparks on the bunker floor
import { ArmsView } from './cockpit/ArmsView.js';
import { AnimArms } from './cockpit/AnimArms.js';   // [C58] own arms on the RTS clips (ArmsView = grey fallback meanwhile)
import { getAnimLibrary } from '../anim/v2/RigLibrary.js';   // [C121] RTS MechRig kit
import { cockpitScreens } from './cockpit/screens.js';
import { missileReadout } from './cockpit/hudValues.js';   // [C32] mask console's missile lights
// [C10] own config area; to be re-exported through src/config.js by the coordinator (docs/notes/c10-cockpit.md)
import { COCKPIT_ARMS, COCKPIT_MODELS, COCKPIT_TOP, COCKPIT_WEAPONS, COCKPIT_SHUTTER } from '../config/cockpit.js';
// [C25] Defense mode: monsters, portals, the building; the lock marker on a monster; the overview while waiting to respawn
import { DEFENSE_VIEW, DEFENSE_SCENE } from '../config.js';
import { MonstersView } from './MonstersView.js';
import { LeapMarkers } from './LeapMarkers.js';   // [C107] Monster Hunter landing circles
import { DefenseSceneView } from './DefenseSceneView.js';
// [C76] Defense building: structures, crystals, the build bar's hologram (BuildControl = the player's build side)
import { StructuresView } from './StructuresView.js';
import { SteelfrontView } from './SteelfrontView.js';   // [C123] Steelfront structures
import { steelfrontFogOf } from './steelfrontVision.js';   // [C144 / C142] lock markers hide enemies under the fog of war
import { ShieldFieldView } from './ShieldFieldView.js';   // [C144] shield bubbles / area fields, seen from the cockpit too
import { CrystalsView } from './CrystalsView.js';
import { BuildControl, BuildPreview } from './BuildPreview.js';
import { isMonsterRef, monsterIdOf, monsterSlot, monsterAimY } from '../sim/monsterRef.js';
import { LOCK } from '../sim/lock.js';
import { MONSTER_STATE, HUNT_HOOK } from '../sim/monsters.js';
import { LensPass } from './LensPass.js';   // [C64] curved screen edges
import { syncRearView } from './RearView.js';   // [C65] rear view (settings.controls.rearView; off = nothing exists)
import { LENS } from '../config.js';    // [C64] src/config/lens.js
import { BUNKER_VIEW } from '../config.js';   // [C67] own lift ride: the eye starts shaftDepth under the bay floor
// [C79] intro flyover (route from the map's data) + highlights of the first countdown (columns, path arrows, ring, labels)
import { ARENA_INTRO } from '../config.js';
import { CAMPAIGN_VARIANT_LOOK, CAMPAIGN_DUST } from '../config.js';   // [C92] campaign arena variants (night, storm); [C99] dust
import { MissionMarkerView } from './MissionMarkerView.js';   // [C92] campaign objective column / ring
import { StormDustView } from './StormDustView.js';   // [C99] blowing dust of the storm variant
import { VehiclesView, escortGroups, vehicleSide } from './VehiclesView.js';   // [C95] campaign vehicles
import { VEHICLE_HUD } from '../config.js';   // [C95]
import { AircraftView } from './AircraftView.js';   // [C97] campaign aircraft
import { AIRCRAFT_HUD } from '../config.js';   // [C97] src/config/aircraft.js
import { HOVER_VIEW } from '../config.js';   // [C84] hover legs: slow hover instead of the step bob
import { buildMapPoints, buildIntroRoute, introBoxes } from './IntroFlyover.js';
import { MapMarkers } from './MapMarkers.js';
import { openPortalMask } from './portalState.js';
import { effectScale as graphicsEffectScale } from '../core/Graphics.js';
import { getRenderSettings } from '../core/Graphics.js';   // [C103] lens overscan target cap (tier, maxRenderResolution)
import { ACT_KIND, ACT_MOVE, detectRadius, hiddenFrom } from '../sim/activeAbilities.js';   // [C86]
import { ACTIVE_VIEW } from '../config.js';   // [C86] active abilities: landing dip, dust
import { WEAPON_FX } from '../config.js';     // [C88] own GLB muzzle flash only with the barrel in view

const NO_MECH = Object.freeze({ cloaked: false, revealed: false, team: -1 });   // [C86] hiddenFrom of a missing mech


// scratch
const _lp = { x: 0, y: 0, scale: 1 };   // [C64] a mapped marker point
const _eye = { x: 0, y: 0, z: 0 };
const _sway = { yaw: 0, pitch: 0 };   // [C113] aimSway scratch
const _rayAim = createAim();   // [C149 round 2] the own predicted sniper shot's trace end on a network client
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _sm = { x: 0, y: 0, z: 0 };
const _fxPos = new THREE.Vector3();   // [C88] own barrel / aim of a GLB muzzle flash
const _fxDir = new THREE.Vector3();
const _fxNdc = new THREE.Vector3();
const _types = ['none', 'none'];
const _intro = { px: 0, py: 0, pz: 0, lx: 0, ly: 0, lz: 0 };   // [C79] flyover camera of the frame
/**
 * Placeholder key per mount of a mech: 'shield' (shield arm, block C8 - wins over its weapon: a workshop shield arm may
 * still carry a bash weapon), else its weapon type, else 'none'
 */
function mountTypes(mech, out) {
  const mounts = mech.def.mounts;
  for (let i = 0; i < out.length; i++) {
    const mt = mounts[i];
    out[i] = !mt ? 'none' : mt.shieldHp > 0 ? 'shield' : mt.weapon ? mt.weapon.type : 'none';
  }
  return out;
}

export class ArenaView {
  /**
   * @param {{ renderer: THREE.WebGLRenderer, sim: object, controls: object, layout: object, effectScale: number,
   *           cfg: { view, fx, frame, console, mech } }} opts
   *   cfg = { view: ARENA_VIEW, fx: ARENA_FX, frame: COCKPIT_FRAME, console: COCKPIT_CONSOLE, mech: MECH_SHAPE,
   *           mechView: MECH_VIEW }
   * @param {{ library: object, arenaId: string, mechTypes: string[] }} [opts.models]  RTS models (block C2M): shared
   *   ModelLibrary (disposed by the caller after this view), arena id (seed of the map object pick), model type per
   *   mech index. Until the library has loaded, obstacles and mechs stay grey boxes.
   * @param {{ style: object, hudLevel: string }} [opts.cockpit]  [C32] the faction's cockpit style
   *   (cockpit/cockpitStyle.js resolveCockpitStyle) and the HUD level; null = Earth models from COCKPIT_MODELS, full
   */
  constructor({ renderer, sim, controls, layout, effectScale, cfg, models = null, cockpit = null }) {
    this.renderer = renderer;
    this.disposed = false;
    this.mapBuilt = null;
    this.sim = sim;
    this.controls = controls;
    this.cfg = cfg;
    const v = cfg.view;
    this.savedAutoClear = renderer.autoClear;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(v.background);
    this.scene.fog = new THREE.Fog(v.background, v.fogNear, v.fogFar);
    this.camera = new THREE.PerspectiveCamera(v.fovDeg, 1, v.near, v.far);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    const hemi = new THREE.HemisphereLight(v.hemiSky, v.hemiGround, v.hemiIntensity);
    const sun = new THREE.DirectionalLight(v.sunColor, v.sunIntensity);
    sun.position.set(v.sunDir.x, v.sunDir.y, v.sunDir.z);
    this.scene.add(hemi, sun);
    this.hemi = hemi;          // [C28] a big map retunes them (MapWorld)
    this.sun = sun;
    this.mapWorld = null;

    // the view's own PRNG (camera shake, sparks, debris): repeatable, and never the simulation's generator
    this.rng = new Rng(v.viewSeed);
    this.buildStatic();
    this.targets = new TargetsView(this.scene, sim, v);
    this.effects = new EffectsView(this.scene, sim, cfg.fx, effectScale, this.rng);
    this.mechs = new MechsView(this.scene, sim, cfg.mechView, cfg.mech, this.rng,
      models ? { library: models.library, types: models.mechTypes, parts: models.parts, paints: models.paints } : null);   // [C62] + loadout parts; [C136] + paint ids
    this.mechs.setCamera(this.camera);   // [C57] off-screen mechs refresh their pose less often
    // [C121] other mechs' tracers start at their animated barrel (MechsView.muzzleWorld), meeting the sim path as own shots
    this.effects.setMuzzleSource(this.mechs, COCKPIT_ARMS.tracerConvergeM);
    // [C144] shield bubbles / area shield domes of every mech; the own bubble round the cockpit camera
    this.shields = new ShieldFieldView(this.scene, sim, { effects: this.effects });
    // [C25] Defense (sim.world.defense): monsters, portals and the building (its grey obstacle box is hidden)
    this.monsters = null;
    this.defenseScene = null;
    if (sim.world.defense && sim.monsters) {
      this.monsters = new MonstersView(this.scene, sim, { cfg: DEFENSE_VIEW, effects: this.effects, rng: this.rng });
      // [C105] Monster Hunter: no building / portals (sim.core null) = no Defense scene (and so no flyover points)
      this.defenseScene = sim.core
        ? new DefenseSceneView(this.scene, sim, { cfg: DEFENSE_SCENE, effects: this.effects, rng: this.rng }) : null;
    }
    // [C107] Monster Hunter (world.defense.hunter): landing circles of the leaping monsters
    // [C125] the Steelfront jungle's bosses (world.defense.jungle) too: the player sees their leap coming as in Monster
    // Hunter (LeapMarkers reads rules.defense.hunter.view.marker, the types' attacks and m.scale - no def.hunter); the
    // knock-down view below follows world.defense.pin, which the jungle leaves null (no knock-down in the simulation)
    this.leapMarkers = this.monsters && (sim.world.defense.hunter || sim.world.defense.jungle)
      ? new LeapMarkers(this.scene, sim, effectScale) : null;
    this.hunterView = this.leapMarkers ? sim.rules.defense.hunter.view : null;
    this.splashColor = this.hunterView ? new THREE.Color(this.hunterView.splashColor) : null;
    // [C109] knock-down (world.defense.pin; null = none): the own cockpit's lie blend 0..1 and the view's pin look
    this.pin = this.leapMarkers ? (sim.world.defense.pin ?? null) : null;
    this.pinView = this.pin ? (this.hunterView?.pin ?? null) : null;
    this.pinLie = 0;
    this.pinLieRad = 0;   // [C109 C111] the hold's cockpit tilt (lieOf: up to a tall head, down to a low one), kept for the blend out
    // [C79] the map's places (from its data) for the intro flyover and the first countdown's highlights
    this.introOn = false;
    this.mapPoints = null;
    this.mapMarkers = null;
    if (this.defenseScene) {
      this.mapPoints = buildMapPoints(sim.world, { portalOrder: sim.defense.portalOrder, mechs: sim.mechs.length,
        team: sim.player.team });
      const pc = DEFENSE_SCENE.portal;
      const teamColors = cfg.mechView?.modelTeamColors;
      this.mapMarkers = new MapMarkers(this.scene, this.mapPoints, {
        portalColor: _c.setHex(pc.colorA).lerp(new THREE.Color(pc.colorB), 0.5).getHex(),
        teamColor: teamColors?.[sim.player.team] ?? teamColors?.[0] ?? DEFENSE_SCENE.core.color,
        core: sim.world.defense.core, groundAt: (x, z) => groundAt(sim.world.arena, x, z),
      });
    }
    // [C76] building (C74: sim.structures / sim.crystals exist only with the build section and the match option on).
    // buildControl is read by the arena (input, command, touch buttons) and the HUD.
    this.structures = sim.structures ? new StructuresView(this.scene, sim, { effects: this.effects, rng: this.rng }) : null;
    // [C123] Steelfront structures; [C131] the RTS models of data/steelfront.json `models` - SteelfrontView reads the
    // local data file itself (no balance here or in the simulation; the same in solo and on a network client)
    this.steelfront = sim.steelfront ? new SteelfrontView(this.scene, sim, { effects: this.effects, effectScale }) : null;
    this.sfFog = steelfrontFogOf(sim);   // [C144 / C142] Steelfront fog of war for the lock markers (null elsewhere)
    this.crystals = sim.crystals ? new CrystalsView(this.scene, sim, { effects: this.effects }) : null;
    this.buildControl = sim.structures ? new BuildControl(sim) : null;
    this.buildPreview = this.buildControl ? new BuildPreview(this.scene, sim, this.buildControl) : null;
    this.overview = false;     // [C25] solo, waiting for the respawn: orbit camera around the building
    this.overviewYaw = 0;
    this.slamSlot = -1;        // [C25] last area strike seen (one dust burst per strike)
    this.slamTick = -1;
    if (models) this.loadWorld(models);
    // C12: team* materials of the cockpit models (arms, console, frame) take the own team's paint, as in the RTS
    const teamColors = cfg.mechView?.modelTeamColors;
    // [C136] where the palette paints (co-op / Practice / free for all): the own chosen paint (MechsView deals it; null until
    // data/paints.json is loaded - Arena preloads it), kept by refreshOwnLoadout / the animated arms through ownTeamColor
    const teamColor = this.mechs.paintHexOf(sim.playerIndex) ?? teamColors?.[sim.player.team] ?? teamColors?.[0] ?? null;
    // frame / console: placeholders at once, the GLB models (COCKPIT_MODELS) replace them once loaded
    // [C32] per faction (data/cockpit.json): helmet + mask console of the style, frame.glb / console.glb as fallback;
    // the HUD level decides what is shown (setHudLevel)
    const files = cockpit?.style?.models ?? null;
    const hudLevel = cockpit?.hudLevel ?? 'full';
    this.hudLevel = hudLevel;
    const cockpitLayout = cockpit?.style?.layout ?? null;   // [C37] layout of the drawn body's cockpit (earth / venus)
    this.frame = new CockpitFrame(this.camera, cfg.frame, COCKPIT_TOP, { modelPath: COCKPIT_MODELS.frame,
      helmetPath: files ? files.helmet : COCKPIT_MODELS.helmet, teamColor, level: hudLevel,
      layout: cockpitLayout, screens: cockpitScreens(sim) });
    // instrument screens: the HUD's CockpitInstruments paints the same atlas (registry keyed by the simulation)
    this.console = new CockpitConsole(cfg.console, layout,
      { screens: cockpitScreens(sim), modelPath: COCKPIT_MODELS.console,
        maskPath: files ? files.maskConsole : COCKPIT_MODELS.maskConsole, teamColor, level: hudLevel,
        cockpit: cockpitLayout });
    this.missiles = { ready: 0, total: 0, missiles: false };   // [C32] mask console's missile lights

    // own arms (block C10): grey placeholders from the loadout until [C58] the own mech type and the animation library
    // have loaded - then AnimArms (the RTS clips, as every other mech) replaces them (#ensureAnimArms). The C12 / C17
    // arms files (models/cockpit/*/arms.glb, data/cockpit.json models.arms) are no longer loaded.
    this.arms = new ArmsView({ camera: this.camera, cfg: COCKPIT_ARMS, shapes: COCKPIT_WEAPONS, effectScale, rng: this.rng,
      teamColor });
    this.arms.setLoadout(mountTypes(sim.player, _types));
    this.effectScale = effectScale;
    this.modelLibrary = models?.library ?? null;
    this.ownArmsType = models?.ownType ?? null;            // optional: the own mech's model type (else by cockpit faction)
    // [C62] own model key (type + loadout parts, MechsView.modelKeyFor) and its failure key: set by #ownType once the type is
    // known - at once when models.ownType names it, so the own arms load with the other mechs during the boot
    this.ownArmsKey = null;
    this.ownArmsFailKey = null;
    if (this.modelLibrary && this.ownArmsType) this.#setOwnKey(this.ownArmsType);
    this.cockpitFaction = cockpit?.style?.faction ?? null;
    this.ownTeamColor = teamColor;
    this.animArmsDone = false;                              // AnimArms created, or its type failed (fallback for good)
    this.armsConsoleTop = null;                             // guard b's console top (NDC) of the last resize
    this.cabin = { x: 0, y: 0, z: 0, q: new THREE.Quaternion() };   // [C58] camera offset of the cabin motion
    this.armMotion = { bobPhase: 0, bobAmp: 0, yawRate: 0 };
    this.armBeam = new Uint8Array(this.arms.arms.length);
    this.muzzleOffsets = new Float32Array(this.arms.arms.length * 3);   // viewmodel muzzle - sim muzzle, per mount
    // [C88 QA] own shot of the tick per mount, its GLB flash drawn after the arms' pose of the frame (updateArms)
    this.ownFxPend = new Uint8Array(this.arms.arms.length);
    this.ownFxArm = new Int8Array(this.arms.arms.length);
    this.ownFxSim = new Float32Array(this.arms.arms.length * 3);   // sim muzzle (a flame cone's start out of view)
    // [C149] the last body hit with a shooter since the previous FIRE (network client: a sniper shot's trace ends there)
    this.rayHit = { on: false, shooter: -1, x: 0, y: 0, z: 0 };
    this.prevYaw = NaN;

    // enemy markers for the HUD, one per mech (index = mech index): on screen + in line of sight, CSS px
    // [C82] co-op: tag / tagX / tagY = the pilot name tag's anchor over an ally (updateNameplates; HudCombat shows a name
    // only where Arena set one: the other humans)
    // [C109] pin / pinX / pinY = the "knocked down" icon's anchor over a downed ally (updatePinMarkers; HudDefense)
    this.markers = sim.mechs.map(() => ({ on: false, x: 0, y: 0, dist: 0, pxPerM: 0, tag: false, tagX: 0, tagY: 0, tagDist: 0,
      pin: false, pinX: 0, pinY: 0 }));
    // [C82 review] only mechs that carry a name (setNameplateMask: the other humans in co-op); none = no work at all
    this.nameplates = false;
    this.tagWanted = new Uint8Array(sim.mechs.length);
    this.tagLos = new Uint8Array(sim.mechs.length);
    this.tagLosTimer = 0;
    // [C25] one more entry after the mechs (index sim.mechs.length): the locked monster (HudDefense draws its bracket;
    // `height` = its height in m). HudCombat only reads the mech indices, so the extra entry is invisible to it.
    this.monsterMarkerIndex = sim.mechs.length;
    if (this.monsters) this.markers.push({ on: false, x: 0, y: 0, dist: 0, pxPerM: 0, height: 0 });
    this.markerLos = new Uint8Array(sim.mechs.length);
    this.losTimer = 0;
    this.losHit = createHit();

    // [C20] spectator: a chase camera behind a living mech instead of the own (destroyed) cockpit; cfg.spectate =
    // ARENA_SPECTATE. The cockpit layers (frame, arms, console) are not drawn meanwhile.
    this.spectate = -1;
    this.specSnap = true;
    this.specX = 0; this.specY = 0; this.specZ = 0; this.specYaw = 0;
    this.specHit = createHit();

    this.width = 1;
    this.height = 1;
    this.focalPx = 1;
    // [C39] world veil while the shutter is closed: dark background, saved visibility of the scene's children
    this.veilColor = new THREE.Color(COCKPIT_SHUTTER.veilColor);
    this.veilSaved = [];
    this.veilBackground = null;
    this.veilShadowAuto = true;
    this.veilShadowNeeds = false;
    // [C72] the opaque helmet covers the own arms: a stencil mask of the frame (#drawHelmetMask) the arms pass skips.
    // Mask material: only the stencil bit, no colour / depth, both sides (the eye sits inside the helmet), no fog.
    this.armsUnderHelmet = cfg.frame.armsUnderHelmet !== false;
    const bit = cfg.frame.armsMaskStencilBit;
    this.armsMaskBit = bit;
    this.helmetMaskMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false,
      side: THREE.DoubleSide, fog: false, stencilWrite: true, stencilRef: bit, stencilFuncMask: bit, stencilWriteMask: bit,
      stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
    this.helmetMaskMat.name = 'helmetArmsMask';
    // [C64] curved screen edges: target + pass (the target only while the strength is above 0)
    // [C103] the live render settings: the graphics tier and maxRenderResolution cap the overscan target
    this.lens = new LensPass(renderer, LENS, { renderSettings: getRenderSettings() });
    // [C65] rear view: a RearView only while the setting is on (setRearView); its HUD root / texts, the last HUD layout and
    // colour (applied when it is created), the own eye of the last cockpit frame (a picture at once when switched on paused)
    this.rear = null;
    this.rearHost = null;
    this.rearFitIn = null;
    this.rearFit = null;
    this.rearColor = null;
    this.rearEye = { x: 0, y: 0, z: 0, yaw: 0, set: false };
    // [C92] campaign: the objective's column / ring, the arena variant's look, a cutscene drawn with this camera
    this.mission = sim.campaign ? new MissionMarkerView(this.scene, sim, effectScale) : null;
    this.variantLook = CAMPAIGN_VARIANT_LOOK[sim.campaign?.plan.variant] ?? null;
    this.applyVariantLook();
    // [C99] a variant with dust (storm): motes blown round the camera (count by the effect density)
    const dustCfg = this.variantLook?.dust ? CAMPAIGN_DUST[this.variantLook.dust] : null;
    this.dust = dustCfg ? new StormDustView(this.scene, dustCfg) : null;
    this.cutsceneOn = false;
    this.cutsceneFov = this.camera.fov;
    this.onFootOn = false;   // [C94] the player on foot: the world from its eyes (renderOnFoot), no cockpit layers
    this.onFootFov = this.camera.fov;
    // [C95] campaign vehicles (sim.vehicles only in missions with vehicle groups): models + HUD brackets. The brackets ride
    // on the marker array as markers.vehicles (per vehicle index: on, x, y, dist, pxPerM, side) - HudCombat draws them,
    // every other reader of the array only sees the mech indices.
    this.vehicles = null;
    if (sim.vehicles) {
      // [C136] campaign: the mission sides' colours (MechsView.teamPaints, neutral bands painted too) when loaded
      this.vehicles = new VehiclesView(this.scene, sim, { effects: this.effects, library: models?.library ?? null,
        teamColors: this.mechs.teamPaints ?? cfg.mechView?.modelTeamColors ?? null, sidePaint: !!this.mechs.teamPaints });
      const escort = escortGroups(sim.campaign?.plan);
      this.vehicleEscort = escort;   // [C95 review] the side is recomputed when a `side` action changes a vehicle's team
      // [C97] an aircraft's bracket: air (HudCombat draws it round), sized from its span (def.markerSize)
      this.markers.vehicles = sim.vehicles.list.map((veh) => ({ on: false, x: 0, y: 0, dist: 0, pxPerM: 0,
        height: veh.def.markerSize ?? veh.def.height, side: vehicleSide(sim, veh, escort), air: veh.air === true,
        team: veh.team, neutral: veh.neutral === true }));
      this.vehicleLos = new Uint8Array(sim.vehicles.list.length);
      this.vehicleLosTimer = 0;
    }
    // [C97] campaign aircraft (sim.vehicles entries with air): models, glow, smoke, crashes; onFlyby = the sound hook
    this.aircraft = null;
    this.onFlyby = null;
    if (sim.vehicles?.airCount > 0) {
      this.aircraft = new AircraftView(this.scene, sim, { effects: this.effects, library: models?.library ?? null,
        teamColors: this.mechs.teamPaints ?? cfg.mechView?.modelTeamColors ?? null, sidePaint: !!this.mechs.teamPaints,   // [C136]
        onFlyby: (i, x, y, z) => this.onFlyby?.(i, x, y, z) });
    }
    this.reset();
  }

  /** [C94] Cockpit frame shown: own cockpit (no spectator / overview / flyover / cutscene / on foot) */
  #frameShown() {
    return this.spectate < 0 && !this.overview && !this.introOn && !this.cutsceneOn && !this.onFootOn;
  }

  /**
   * [C94] On foot (fov = the on-foot camera fov) or back in the cockpit (its fov again): the cockpit frame, arms, console and
   * rear view are not drawn on foot; the mission column stays.
   */
  setOnFoot(on, fov = this.onFootFov) {
    if (on === this.onFootOn) return;
    this.onFootOn = on;
    if (on) {
      this.onFootFov = this.camera.fov;
      if (fov !== this.camera.fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); this.focalPx = (this.height / 2) / Math.tan((fov * DEG_TO_RAD) / 2); }
    } else if (this.camera.fov !== this.onFootFov) {
      this.camera.fov = this.onFootFov;
      this.camera.updateProjectionMatrix();
      this.focalPx = (this.height / 2) / Math.tan((this.onFootFov * DEG_TO_RAD) / 2);
    }
    this.frame.group.visible = this.#frameShown();
    for (const mk of this.markers) mk.on = false;
  }

  /**
   * [C94] One frame on foot: footView (OnFootView) poses the camera at the pedestrian's eyes; the world, the mission column
   * and effects - no cockpit, arms, console, rear view or lock markers. alpha = the drivers' tick share.
   */
  renderOnFoot(dt, alpha, footView, look) {
    const frozen = this.sim.phase !== PHASE.PLAYING;
    if (frozen) alpha = 1;
    footView.pose(this.camera, dt, alpha, look, frozen);
    this.camera.updateMatrixWorld();
    this.targets.update(dt, alpha);
    this.mechs.update(dt, alpha, this.#cullCamera());   // [C103] the overscan edge counts as on screen
    this.mechs.emitLandings(this.effects, this.cfg.fx.sparksPerWreck, this.cfg.mech.eyeHeight);
    this.mechs.emitFlames(frozen ? 0 : dt, this.effects);
    this.vehicles?.update(dt, alpha, frozen, this.camera);   // [C95]; [C102] camera = GLB LOD distance
    this.aircraft?.update(dt, alpha, frozen, this.camera);   // [C97]
    this.bunkerView?.update(dt);
    this.mission?.update(dt, this.camera);   // [C98 QA2] camera: the column fades out around it
    this.dust?.update(dt, this.camera);   // [C99] the weather blows on (also while the round waits)
    this.shields.update(dt, alpha, this.camera, false);   // [C144] on foot: the own mech's shield seen from outside
    this.effects.update(dt, alpha);
    for (const mk of this.markers) mk.on = false;
    this.#clearVehicleMarkers();
    this.draw();
  }

  /** [C92] Fog / background / light of the campaign arena variant (night, storm); again after the big map set its own */
  applyVariantLook() {
    const k = this.variantLook;
    if (!k) return;
    // [C98] a big map's sky dome (MapSky: the planet's day sky, drawn without fog) would stay bright over a night /
    // storm: hide it, the flat variant colour shows behind the fog instead (district7 night = Z4)
    if (this.mapWorld?.sky) this.mapWorld.sky.mesh.visible = false;
    if (this.scene.background?.isColor) this.scene.background.setHex(k.sky);
    if (this.scene.fog) {
      this.scene.fog.color.setHex(k.fogColor);
      this.scene.fog.near = k.fogNear;
      this.scene.fog.far = k.fogFar;
    }
    this.hemi.intensity *= k.light;
    this.sun.intensity *= k.light;
  }

  /**
   * [C65] Rear view on / off at once (settings.controls.rearView). host = { root: HUD root, t } (needed to switch on).
   * Off disposes it: no camera, render target, pass or DOM frame.
   */
  setRearView(on, host = this.rearHost) {
    this.rearHost = host;
    const was = this.rear;
    this.rear = syncRearView(this.rear, on === true && !!host, host ? {
      renderer: this.renderer, scene: this.scene, worldCamera: this.camera, root: host.root, t: host.t,
    } : null);
    if (!this.rear || this.rear === was) return;
    if (this.rearFit) this.rear.setLayout(this.rearFitIn.w, this.rearFitIn.h, this.rearFitIn, this.rearFit);
    if (this.rearColor) this.rear.setColor(this.rearColor);
    const e = this.rearEye;
    if (e.set) this.rear.pose(e.x, e.y, e.z, e.yaw);
  }

  /** [C65] The HUD layout (Hud.fitIn / Hud.fit after each refit): where the rear view frame goes */
  setRearLayout(fitIn, fit) {
    this.rearFitIn = fitIn;
    this.rearFit = fit;
    this.rear?.setLayout(fitIn.w, fitIn.h, fitIn, fit);
  }

  /** [C65] Frame colour of the rear view (the HUD colour) */
  setRearColor(css) {
    this.rearColor = css;
    this.rear?.setColor(css);
  }

  /**
   * [C39] The real cockpit is laid out: the helmet / frame model with its own shutter, and the console model (level full)
   * has finished loading (applied or failed). Until then the boot overlay keeps its darkness.
   */
  get cockpitReady() {
    return this.frame.cockpitReady && (!this.console.visible || this.console.loadSettled);
  }

  /** [C39] Shutter entry of the loaded cockpit's layout ({ kind, openSeconds?, skipSeconds?, closeSeconds? }) */
  get shutterSpec() { return this.frame.shutterSpec; }

  /**
   * [C39] Camera at the own eye, aiming like `aim` ({ torsoYaw, pitch }), without bob / shake (before the first render():
   * a boot draw must not show the world from the arena origin)
   */
  poseCamera(aim) {
    if (this.spectate >= 0 || this.overview) return;
    const p = this.sim.player;
    eyePosition(p.x, p.z, aim.torsoYaw, this.cfg.mech, _eye, this.sim.world.arena);   // [C68] eye on the bunker floor / ramp
    _eye.y += this.liftOffset(p, 0) + p.alt;   // [C67] riding up the lift, [C86] height over the ground
    this.camera.position.set(_eye.x, _eye.y, _eye.z);
    this.camera.rotation.set(aim.pitch, aim.torsoYaw, 0);
    this.camera.updateMatrixWorld();
  }

  /**
   * [C67] Height of mech m's lift ride under its bay floor (0 or negative): -shaftDepth at the ride's start .. 0 on
   * arrival, as MechsView raises the other mechs (BUNKER_VIEW.shaftDepth x ride left / liftSeconds). alpha 0..1 carries
   * the tick on, so the own camera rises smoothly between ticks. 0 when not riding.
   */
  liftOffset(m, alpha) {
    if (!(m.arriving > 0) || this.mechs.liftStopped) return 0;   // [C76] Defense round over mid-ride: at the floor
    const ride =Math.max(0, m.arriving - alpha * this.sim.dt);
    return -BUNKER_VIEW.shaftDepth * clamp(ride / this.mechs.liftSeconds, 0, 1);
  }

  /**
   * [C39] Hides the world (everything but the camera with its cockpit and the lights) and darkens the background.
   * [C64] background = what to show behind the cockpit (null = nothing: the flat frame pass over the curved world).
   */
  #veilWorld(background = this.veilColor) {
    const list = this.scene.children;
    const saved = this.veilSaved;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      saved[i] = o.visible;
      if (o !== this.camera && !o.isLight) o.visible = false;
    }
    this.veilBackground = this.scene.background;
    this.scene.background = background;
    // the shadow map must not be rebuilt from the hidden world (MapWorld bakes it once: autoUpdate false + needsUpdate)
    const sm = this.renderer.shadowMap;
    this.veilShadowAuto = sm.autoUpdate;
    this.veilShadowNeeds = sm.needsUpdate;
    sm.autoUpdate = false;
    sm.needsUpdate = false;
  }

  /** [C39] Restores what #veilWorld changed (the scene's children are the same: nothing is added during a draw) */
  #unveilWorld() {
    const list = this.scene.children;
    const saved = this.veilSaved;
    for (let i = 0; i < list.length; i++) list[i].visible = saved[i];
    this.scene.background = this.veilBackground;
    this.veilBackground = null;
    const sm = this.renderer.shadowMap;
    sm.autoUpdate = this.veilShadowAuto;
    sm.needsUpdate = this.veilShadowNeeds;
  }

  buildStatic() {
    const v = this.cfg.view;
    const arena = this.sim.world.arena;
    const size = arena.half * 2;
    this.groundGeo = new THREE.PlaneGeometry(size + v.groundMargin * 2, size + v.groundMargin * 2);
    this.groundMat = new THREE.MeshLambertMaterial({ color: v.groundColor });
    const ground = new THREE.Mesh(this.groundGeo, this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    this.ground = ground;      // [C28] hidden under a big map's own ground
    this.grid = new THREE.GridHelper(size, Math.round(size / v.gridStep), v.gridColor, v.gridColor);
    this.grid.position.y = v.gridLift;

    const boxes = arena.obstacles.length + arena.walls.length;
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.boxMat = new THREE.MeshLambertMaterial({ color: v.boxBaseColor });
    this.boxes = new THREE.InstancedMesh(this.boxGeo, this.boxMat, boxes);
    let i = 0;
    const put = (b, color) => {
      _m.makeScale(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
      _m.setPosition((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
      this.boxes.setMatrixAt(i, _m);
      this.boxes.setColorAt(i, _c.setHex(color));
      i++;
    };
    for (const b of arena.obstacles) put(b, v.obstacleColor);
    for (const b of arena.walls) put(b, v.wallColor);
    // [C76] structures (C74 dynamic obstacles, o.structure = slot; a network client may join with some standing) are drawn
    // by StructuresView: their boxes stay out of the batch (they would stay as crates after the structure fell)
    _m.makeScale(0, 0, 0);
    for (let k = 0; k < arena.obstacles.length; k++) if (arena.obstacles[k].structure !== undefined) this.boxes.setMatrixAt(k, _m);
    // [C25] the Defense building is drawn by DefenseSceneView: its box (o.core) stays out of the batch
    if (this.sim.world.defense) {
      _m.makeScale(0, 0, 0);
      for (let k = 0; k < arena.obstacles.length; k++) if (arena.obstacles[k].core) this.boxes.setMatrixAt(k, _m);
    }
    this.boxes.instanceMatrix.needsUpdate = true;
    // [C68] the team bunkers (walls, sunken floor, ramps, shafts, barriers): BunkerView draws their boxes (o.bunker)
    this.bunkerView = BunkerView.create({ scene: this.scene, sim: this.sim });
    if (this.bunkerView) {
      _m.makeScale(0, 0, 0);
      for (let k = 0; k < arena.obstacles.length; k++) if (arena.obstacles[k].bunker !== undefined) this.boxes.setMatrixAt(k, _m);
      this.bunkerView.attachGround([this.groundMat]);
    }
    if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true;
    this.boxes.computeBoundingSphere();
    this.scene.add(ground, this.grid, this.boxes);
  }

  /**
   * [C28] The look of the arena: a big map (arena data with `planet` + pieces / ground) gets MapWorld (planet light,
   * ground, buildings of the data's pieces); any other arena (or a failed load) the C2M map objects in its boxes.
   */
  async loadWorld(models) {
    let data = null;
    try {
      data = await loadMapData(models.arenaId);
    } catch (err) {
      console.warn('[crew] big-map data not loaded', err);
    }
    if (this.disposed) return;
    if (!data) {
      models.library.loadMapObjects()
        .then(() => this.applyMapModels(models.library, models.arenaId))
        .catch((err) => console.warn('[crew] map objects not loaded', err));
      return;
    }
    const obstacles = this.sim.world.arena.obstacles;
    // [C94] campaign script props (visual map pieces, no collision): drawn like the map's backdrop (detail 1 = always)
    const props = this.sim.campaign?.plan.props;
    if (props?.length) data.arena.backdrop = [...(data.arena.backdrop ?? []), ...props.map((p) => ({ ...p, detail: 1, scripted: true }))];   // [C99] scripted: no culture check
    try {
      this.mapWorld = this.#createMapWorld(models, data, obstacles);
      this.#createWater(data.arena);   // [C106] water round an island (shape circle)
      this.applyVariantLook();   // [C92] the map's look came in over the variant's
      this.bunkerView?.attachGround(this.mapWorld.ground?.materials() ?? []);   // [C68] the terrain opens over the sunken floor
    } catch (err) {
      console.error('[crew] big map not built (grey boxes stay)', err);
    }
  }

  /**
   * [C106] An island arena (data shape "circle" + water): the water ring (WaterView, detail by GRAPHICS.map.water) and
   * no grey outer walls (the sea is the edge; the simulation's walls stay far out in the water for the projectiles).
   */
  #createWater(arena) {
    if (arena.shape !== 'circle' || !arena.water) return;
    const look = resolveMapEnvironment(MAP_PLANETS, MAP_SETTINGS, arena).look;
    this.water = new WaterView({ water: arena.water, sunDir: look.sunDir, tier: mapGraphics().water });
    this.scene.add(this.water.mesh);
    // the walls follow the obstacles in the boxes (buildStatic): scaled away; the grey obstacle boxes stay until the
    // map pieces are in (onPieces hides them)
    _m.makeScale(0, 0, 0);
    for (let i = this.sim.world.arena.obstacles.length; i < this.boxes.count; i++) this.boxes.setMatrixAt(i, _m);
    this.boxes.instanceMatrix.needsUpdate = true;
    this.boxes.computeBoundingSphere();
  }

  #createMapWorld(models, data, obstacles) {
    return new MapWorld({
      scene: this.scene, renderer: this.renderer, data, library: models.library,
      lights: { hemi: this.hemi, sun: this.sun },
      // [C129] a map with faction sides: each half in the cultures of its team's faction (Steelfront: the voted
      // factions, prepared by steelfrontWorld.js; null = the arena's defaults), sky / light of the player's team
      sides: { factions: this.sim.world.steelfront?.factions ?? this.sim.match?.factions ?? null, team: this.sim.player?.team ?? 0 },
      onGround: () => { this.ground.visible = false; this.grid.visible = false; },
      onPieces: ({ edge }) => {
        if (this.disposed) return;
        if (edge) { this.boxes.visible = false; return; }   // the edge pieces stand in for the outer walls too
        _m.makeScale(0, 0, 0);
        for (let i = 0; i < obstacles.length; i++) this.boxes.setMatrixAt(i, _m);   // obstacles come first
        this.boxes.instanceMatrix.needsUpdate = true;
        this.boxes.computeBoundingSphere();
      },
    });
  }

  /**
   * Obstacles as RTS map objects (each model fitted into its collision box, which stays the simulation's); the grey
   * obstacle boxes are hidden, the outer walls stay boxes. No-op when the library has no map models (load failed).
   */
  applyMapModels(library, arenaId) {
    if (this.disposed || this.mapBuilt) return;
    const obstacles = this.sim.world.arena.obstacles;
    // [C25] the Defense building (o.core) is no map object: DefenseSceneView draws it
    const rects = [];
    for (const o of obstacles) if (!o.core && o.structure === undefined) rects.push(rectFromBox(o));   // [C76] no structures
    this.mapBuilt = new MapObjectModels(library, { seed: arenaId }).build(rects, { parent: this.scene });
    if (!this.mapBuilt) return;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < obstacles.length; i++) this.boxes.setMatrixAt(i, _m);   // obstacles come first in buildStatic
    this.boxes.instanceMatrix.needsUpdate = true;
    this.boxes.computeBoundingSphere();
  }

  /** New round: forget animation state */
  reset() {
    this.bobPhase = 0;
    this.bobY = 0;
    this.hoverTime = 0;   // [C84] s of the cockpit hover (hover legs)
    this.shakeTimer = 0;
    this.landShake = 0; this.landTimer = 0;   // [C86] own landing dip (m, s left)
    this.recoil = 0;
    this.deathTime = 0;
    this.pinLie = 0; this.pinLieRad = 0;   // [C109]
    this.pullTime = 0;   // [C112] s of the current tentacle drag (cockpit shudder phase); the constructor calls reset()
    this.losTimer = 0;
    this.markerLos.fill(0);
    this.ownFxPend.fill(0);    // [C88 QA]
    if (this.rayHit) this.rayHit.on = false;   // [C149 round 2] (the constructor calls reset() before rayHit exists)
    this.tagLos.fill(0);       // [C82]
    this.tagLosTimer = 0;
    for (const mk of this.markers) { mk.on = false; mk.tag = false; }
    if (this.markers.vehicles) for (const mk of this.markers.vehicles) mk.on = false;   // [C95]
    this.vehicleLos?.fill(0);
    this.vehicleLosTimer = 0;
    this.rng.seed(this.cfg.view.viewSeed);
    this.effects.clear();
    this.shields.clear();   // [C144]
    this.mechs.reset();
    this.console.reset();
    this.arms.reset();
    this.prevYaw = NaN;
    this.monsters?.reset();      // [C25]
    this.leapMarkers?.reset();   // [C107]
    this.defenseScene?.reset();
    this.structures?.reset();    // [C76]
    this.steelfront?.reset();    // [C123]
    this.crystals?.reset();
    this.mission?.reset();       // [C92]
    this.vehicles?.reset();      // [C95]
    this.aircraft?.reset();      // [C97]
    this.buildControl?.reset();
    this.overview = false;
    this.setSpectate(-1);
  }

  /**
   * [C20] Watch mech i through the chase camera (-1 = back in the own cockpit). A new mech snaps the camera behind it;
   * the cockpit frame (with its shutter) hides meanwhile, arms and console are skipped in draw().
   */
  setSpectate(i) {
    const next = this.cfg.spectate && i >= 0 && i < this.sim.mechs.length ? i : -1;
    if (next === this.spectate) return;
    this.spectate = next;
    this.specSnap = true;
    this.frame.group.visible = this.#frameShown();   // [C94] + on foot
  }

  /** [C25] Solo overview of the building while waiting for the respawn (the cockpit layers hide meanwhile) */
  setOverview(on) {
    if (on === this.overview) return;
    this.overview = on;
    this.specSnap = true;
    this.frame.group.visible = this.#frameShown();   // [C94] + on foot
  }

  // ---------------------------------------------------------------- [C79] intro flyover

  /** Weak graphics (effect density below ARENA_INTRO.lowEffectScale): shorter flight, no columns / arrows / ring */
  get introLow() { return graphicsEffectScale() < ARENA_INTRO.lowEffectScale; }

  /** The map has places to fly over (Defense) */
  get introAvailable() { return !!this.mapPoints; }

  /**
   * The flyover route of this map (IntroFlyover.js, from the map's data) ending at the own mech's start / bunker;
   * null = nothing to fly over. Length by the graphics setting.
   */
  buildIntroRoute() {
    if (!this.mapPoints) return null;
    const p = this.sim.player;
    const yaw = p.legYaw + p.twist;
    eyePosition(p.x, p.z, yaw, this.cfg.mech, _eye, this.sim.world.arena);
    return buildIntroRoute(this.sim.world, this.mapPoints, { x: _eye.x, y: _eye.y, z: _eye.z, yaw },
      { seconds: this.introLow ? ARENA_INTRO.lowSeconds : ARENA_INTRO.seconds, boxes: introBoxes(this.sim.world) });
  }

  /** The flyover's labels go into `container` (the arena root) while it plays */
  attachIntroLabels(container, t) { this.mapMarkers?.attachLabels(container, t); }

  /** The highlights of the first countdown: wave 0 of a living round, not on weak graphics */
  #updateMapMarkers(dt) {
    const mk = this.mapMarkers;
    if (!mk) return;
    const sim = this.sim;
    const show = !this.introLow && sim.defense.wave === 0 && sim.core?.alive !== false && sim.phase === PHASE.PLAYING;
    mk.update(dt, show, show ? openPortalMask(sim, sim.world.defense.portals.length) : mk.openMask);
  }

  /**
   * One frame of the flyover (IntroFlyover.sample = the camera): the world only (no cockpit, arms, console, markers),
   * the highlights and the labels; alpha = the drivers' tick share (1 while the single player match waits).
   */
  renderIntro(dt, alpha, flyover) {
    if (!this.introOn) {
      this.introOn = true;
      this.frame.group.visible = false;
    }
    flyover.sample(_intro);
    const dx = _intro.lx - _intro.px, dy = _intro.ly - _intro.py, dz = _intro.lz - _intro.pz;
    this.camera.position.set(_intro.px, _intro.py, _intro.pz);
    this.camera.rotation.set(Math.atan2(dy, Math.hypot(dx, dz)), yawOf(dx, dz), 0);
    this.camera.updateMatrixWorld();
    const frozen = this.sim.phase !== PHASE.PLAYING;
    if (frozen) alpha = 1;
    this.targets.update(dt, alpha);
    this.mechs.update(dt, alpha);
    this.vehicles?.update(dt, alpha, frozen, this.camera);   // [C95]; [C102] camera = GLB LOD distance
    this.aircraft?.update(dt, alpha, frozen, this.camera);   // [C97]
    if (this.monsters) {
      this.monsters.update(dt, alpha, this.camera, frozen);   // [C103] no lens in the flyover (#lensOn)
      this.defenseScene?.update(dt, frozen);   // [C105] none in Monster Hunter
      this.leapMarkers?.update(dt, frozen);    // [C107]
    }
    this.buildControl?.clearAim();
    this.buildPreview?.update(alpha);
    this.structures?.update(dt, frozen);
    this.crystals?.update(dt, frozen);
    this.bunkerView?.update(dt);
    this.steelfront?.update(dt, alpha, this.camera);   // [C123]; [C142] fog frame without waves
    this.effects.update(dt, alpha);
    for (const mk of this.markers) mk.on = false;
    this.#clearVehicleMarkers();   // [C95]
    this.#updateMapMarkers(dt);
    this.mapMarkers?.updateLabels(this.camera, this.width, this.height, flyover.stopPoint);
    this.draw();
  }

  /**
   * [C92] One frame of a campaign cutscene (C93 CutscenePlayer posed this.camera: position, lookAt, fov): the world only,
   * like the flyover - no cockpit, arms, console, markers or mission column.
   */
  renderCutscene(dt, alpha) {
    if (!this.cutsceneOn) {
      this.cutsceneOn = true;
      this.cutsceneFov = this.camera.fov;
      this.frame.group.visible = false;
      this.mission?.setVisible(false);
    }
    this.camera.updateMatrixWorld();
    const frozen = this.sim.phase !== PHASE.PLAYING;
    if (frozen) alpha = 1;
    this.targets.update(dt, alpha);
    this.mechs.update(dt, alpha);
    this.vehicles?.update(dt, alpha, frozen, this.camera);   // [C95]; [C102] camera = GLB LOD distance
    this.aircraft?.update(dt, alpha, frozen, this.camera);   // [C97]
    this.dust?.update(dt, this.camera);   // [C99] the storm in a cutscene too
    this.effects.update(dt, alpha);
    for (const mk of this.markers) mk.on = false;
    this.#clearVehicleMarkers();
    this.draw();
  }

  /** [C92] The cutscene is over: the cockpit camera (its fov) and frame back */
  endCutscene(aim) {
    if (!this.cutsceneOn) return;
    this.cutsceneOn = false;
    if (this.camera.fov !== this.cutsceneFov) { this.camera.fov = this.cutsceneFov; this.camera.updateProjectionMatrix(); }
    this.frame.group.visible = this.#frameShown();   // [C94] + on foot
    this.mission?.setVisible(true);
    if (aim) this.poseCamera(aim);
  }

  /** The flyover is over: back to the own cockpit (labels gone; the highlights stay for the countdown) */
  endIntro(aim) {
    if (!this.introOn && !this.mapMarkers?.labels) return;
    this.introOn = false;
    this.mapMarkers?.hideLabels();
    this.frame.group.visible = this.#frameShown();   // [C94] + on foot
    if (aim) this.poseCamera(aim);
  }

  /** Screen size in CSS px (after renderer.setSize and the control layout update) */
  resize(w, h) {
    this.width = w;
    this.height = h;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.focalPx = (h / 2) / Math.tan((this.camera.fov * DEG_TO_RAD) / 2);
    this.lens.setView(this.camera.fov, this.camera.aspect);   // [C64]
    this.frame.layout();
    this.console.resize(w, h);
    // [C17] real top edge of the side consoles (NDC) for the arm guard b); setConsoleTop lays the arms out again
    this.armsConsoleTop = -1 + (2 * this.cfg.console.sideHeight * this.console.layout.u) / Math.max(1, h);
    this.arms.setConsoleTop(this.armsConsoleTop);
  }

  /**
   * [C32] HUD level ('full' | 'light' | 'clear') at once, without a new arena: the helmet shows its parts of the level,
   * the mask console only in 'full'. Loaded models stay (hidden), so switching back downloads nothing.
   */
  setHudLevel(level) {
    if (level === this.hudLevel) return;
    this.hudLevel = level;
    this.frame.setLevel(level);
    this.console.setLevel(level);
  }

  /**
   * [C149] Trace of a hitscan shot (src/sim/shotRay.js: the sniper arms), the slot ray's short line (EffectsView.auxRay,
   * its life / cap = the graphics setting of the slot rays): from the FIRE muzzle to the shot's end. Host / solo: the sim
   * arm holds the end of this very shot (weapons.js fireShotRay: beamX..Z, rayTick = firedTick). Network client (the arm
   * fields are not on the wire): the shot's hit events come just before its FIRE (fireShotRay runs before mech.js pushes
   * FIRE), so the last HIT_* of the same shooter since the previous FIRE is its end; a miss there has no trace (flash only).
   * [C149 round 2] The record lives only within one frame's batch of events (render() and reset() clear it). The own FIRE on
   * a client is the prediction's (NetMirror): its hits come later from the host (whose FIRE is dropped), so it never takes
   * the record; its trace ends at the local aim point (aim.js aimPoint on the predicted own mech; it writes only the sim's
   * scratch hit and this view's scratch aim, never the state).
   */
  #shotRayEvent(e) {
    const r = this.rayHit;
    switch (e.type) {
      case EV.HIT_MECH: case EV.HIT_MONSTER: case EV.HIT_TARGET: case EV.VEHICLE_HIT: case EV.SF_HIT:
        if (e.f & EV_FLAG.BEAM) return;   // a laser beam's tick, not a shot
        r.on = true; r.shooter = e.d; r.x = e.x; r.y = e.y; r.z = e.z;
        return;
      case EV.FIRE: break;
      default: return;
    }
    const own = e.b === this.sim.playerIndex;
    const near = r.on && r.shooter === e.b && !own;
    r.on = false;
    const m = this.sim.mechs[e.b];
    const arm = m?.arms[e.a];
    if (!arm || !isShotRay(arm.weapon)) return;
    let ex, ey, ez;
    if (arm.rayTick >= 0 && arm.rayTick === arm.firedTick) { ex = arm.beamX; ey = arm.beamY; ez = arm.beamZ; }
    else if (near) { ex = r.x; ey = r.y; ez = r.z; }
    else if (own) { aimPoint(this.sim, m, _rayAim); ex = _rayAim.x; ey = _rayAim.y; ez = _rayAim.z; }
    else return;
    this.effects.auxRay(e.x, e.y, e.z, ex, ey, ez, m.team === this.sim.player.team);
  }

  /** One simulation event (called after each tick for every event of the tick) */
  onEvent(e) {
    const fx = this.cfg.fx;
    const me = this.sim.playerIndex;
    const wfx = this.effects.weaponFx;   // [C88] GLB weapon effects (false from every call = today's look)
    this.#shotRayEvent(e);   // [C149] a sniper shot's trace (before the cases: FIRE of another mech breaks early)
    switch (e.type) {
      case EV.FIRE: {
        if (e.b !== me) {   // other mech's muzzle: [C88] GLB flash at once (user 2026-12-12), fewer sparks beside it
          // [C121] at the animated barrel of the drawn mech (view only; the sim's muzzle stays in the event)
          const at = this.mechs.muzzleWorld(e.b, e.a, _fxPos) ? _fxPos : null;
          const mx = at ? at.x : e.x, my = at ? at.y : e.y, mz = at ? at.z : e.z;
          this.effects.burstWith(mx, my, mz, fx.sparksPerEnemyShot, wfx.fire(e.b, e.a, mx, my, mz));
          break;
        }
        const arm = this.sim.player.arms[e.a];
        if (arm) {
          this.console.onFire(arm.mount.index);   // the trigger on that mount's side (empty mounts have no arm)
          this.arms.onFire(arm.mount.index);      // recoil / punch / flash of that arm
          // [C88] own shot recorded now; its GLB flash at the cockpit arm's barrel after the arms' pose of the frame
          // (updateArms, QA: not in the air before the arm is up), where it replaces the arm's box flash
          const mi = arm.mount.index;
          if (wfx.on && mi < this.ownFxPend.length) {
            wfx.fire(me, e.a, e.x, e.y, e.z, true);
            this.ownFxPend[mi] = 1;
            this.ownFxArm[mi] = e.a;
            this.ownFxSim[mi * 3] = e.x; this.ownFxSim[mi * 3 + 1] = e.y; this.ownFxSim[mi * 3 + 2] = e.z;
          }
        }
        const type = arm?.weapon.type;
        this.recoil += (this.cfg.view.recoilDeg[type] ?? 0) * DEG_TO_RAD;
        break;
      }
      case EV.ENEMY_FIRE: this.effects.burst(e.x, e.y, e.z, fx.sparksPerEnemyShot); break;
      // [C85] torso / legs slot weapon: sparks at its muzzle (own too: it is outside the arms' recoil / console), a ray
      // also a short trace and sparks where it ended ((u, c, v), C85 fix); the EMP a wreck-sized burst + a growing ring.
      // Network client (C85 fix): a PREDICTED own shot has no end yet, the host's SHOWN copy no muzzle again.
      // [C88] GLB: flash (bit 1) and the ray's beam + end impact (bit 2) of WeaponFx.auxFire; the EMP's wave + impact
      // after it (WeaponFx.emp) replace the ring
      case EV.AUX_FIRE: {
        const g = wfx.auxFire(e, e.b === me);
        if (!(e.f & EV_FLAG.SHOWN)) this.effects.burstWith(e.x, e.y, e.z, fx.sparksPerEnemyShot, (g & 1) !== 0);
        if (e.d === AUX_KIND.RAY && !(e.f & EV_FLAG.PREDICTED)) {
          if (!(g & 2)) this.effects.auxRay(e.x, e.y, e.z, e.u, e.c, e.v, this.sim.mechs[e.b]?.team === this.sim.player.team);
          this.effects.burstWith(e.u, e.c, e.v, fx.sparksPerHit, (g & 2) !== 0);
        }
        break;
      }
      case EV.EMP_BLAST: {
        const g = wfx.emp(e, e.a === me);
        this.effects.burstWith(e.x, e.y, e.z, fx.sparksPerWreck, g);
        if (!g) this.effects.empRing(e.x, e.y, e.z, e.c);   // [C85 fix] c = radius
        break;
      }
      // [C86] active abilities: dust at a take-off / landing (not of a hidden enemy), sparks of a charge hit; the own
      // landing dips the cockpit (landShake, x the walk bob setting)
      case EV.ACTIVE_START:
        if (e.c !== ACT_KIND.CLOAK && !hiddenFrom(this.sim.mechs[e.a] ?? NO_MECH, this.sim.player.team)) {
          this.effects.burst(e.x, e.y, e.z, fx.sparksPerImpact);
        }
        break;
      case EV.ACTIVE_END:
        if (e.a === me && e.c > 0) {
          const A = ACTIVE_VIEW;
          this.landShake = A.landShakeMax * clamp(e.c / A.landShakeSpeed, 0, 1);
          this.landTimer = A.landShakeSeconds;
        }
        if (e.c > 0 && !hiddenFrom(this.sim.mechs[e.a] ?? NO_MECH, this.sim.player.team)) this.effects.burst(e.x, e.y, e.z, fx.sparksPerImpact);
        break;
      case EV.CHARGE_HIT:
        this.effects.burst(e.x, e.y, e.z, fx.sparksPerHit);
        if (e.d === me) { this.shakeTimer = this.cfg.view.shakeSeconds; this.arms.onHit(); }   // rammed
        else if (e.a === me) this.shakeTimer = this.cfg.view.shakeSeconds;                     // own ram landed
        break;
      // [C88] impacts: the GLB impact of the weapon (WeaponFx finds it from the tracked projectile / the shooter's last
      // shot), fewer sparks beside it
      case EV.IMPACT:   // [C88 review D3] a laser beam's tick on a surface (BEAM): no GLB impact (armBeam holds one)
        this.effects.burstWith(e.x, e.y, e.z, fx.sparksPerImpact,
          (e.f & EV_FLAG.BEAM) === 0 && wfx.impact(e.x, e.y, e.z, -1, e.a));
        if (e.a === SURFACE.WALL) this.bunkerView?.onImpact(e.x, e.y, e.z);   // [C68] a light barrier flashes
        break;
      case EV.MELEE_HIT:
        this.effects.burstWith(e.x, e.y, e.z, fx.sparksPerMelee, wfx.melee(e, e.b === me));
        if (e.a === SURFACE.WALL) this.bunkerView?.onImpact(e.x, e.y, e.z);   // [C68]
        if (e.b === me) this.shakeTimer = this.cfg.view.shakeSeconds;   // own fist landed: the cockpit jolts
        break;
      case EV.MISSILE_HIT:
        this.effects.burstWith(e.x, e.y, e.z, fx.sparksPerMissile, wfx.impact(e.x, e.y, e.z, e.d, e.a));
        if (e.a === SURFACE.WALL) this.bunkerView?.onImpact(e.x, e.y, e.z);   // [C68]
        break;
      case EV.SHIELD_HIT:
        if (e.b !== me && !(e.f & EV_FLAG.BEAM)) this.effects.burst(e.x, e.y, e.z, fx.sparksPerShield);
        break;
      // laser beam ticks (EV_FLAG.BEAM, every tick): no sparks (EffectsView draws the beam's own), no shake restart
      case EV.HIT_TARGET:
        this.targets.onHit(e.a, e.b);
        if (!(e.f & EV_FLAG.BEAM)) {
          this.effects.burstWith(e.x, e.y, e.z, fx.sparksPerHit, wfx.impact(e.x, e.y, e.z, e.d, SURFACE.TARGET));   // [C88]
        }
        break;
      case EV.HIT_MECH: {
        const beam = (e.f & EV_FLAG.BEAM) !== 0;
        if (e.a === me) {
          if (!beam || this.shakeTimer <= 0) { this.shakeTimer = this.cfg.view.shakeSeconds; this.arms.onHit(); }
        }
        else {
          this.mechs.onHit(e.a, e.b, beam);   // [C84] a beam tick: flash only, no hover_hit stagger
          // [C88] + the GLB impact (never on the own mech: it would fill the cockpit view)
          if (!beam) this.effects.burstWith(e.x, e.y, e.z, fx.sparksPerHit, wfx.impact(e.x, e.y, e.z, e.d, SURFACE.MECH));
        }
        break;
      }
      case EV.PART_DESTROYED: this.mechs.onPartDestroyed(e.a, e.b, e.u === 1); break;   // [C60] u = 1: broken, stays on
      case EV.MECH_DESTROYED:
        // [C84] a hover wreck bursts when its hover_death has landed (MechsView.emitLandings), not now
        if (e.a !== me && !this.mechs.holdsWreckBurst(e.a)) this.effects.burst(e.x, this.cfg.mech.eyeHeight + groundAt(this.sim.world.arena, e.x, e.z), e.z, fx.sparksPerWreck);   // [C68]
        break;
      case EV.VEHICLE_FIRE:        // [C95] campaign vehicles: muzzle sparks, hits, destruction (VehiclesView)
      case EV.VEHICLE_HIT:
      case EV.VEHICLE_DESTROYED:
        // [C97] an aircraft's events go to AircraftView
        if (this.aircraft && this.sim.vehicles.list[e.a]?.air) this.aircraft.onEvent(e, fx);
        else this.vehicles?.onEvent(e, fx);
        break;
      case EV.AIRCRAFT_CRASH:           // [C97] a shot-down aircraft hits the ground; a bomb released
      case EV.AIRCRAFT_BOMB:
        this.aircraft?.onEvent(e, fx);
        break;
      default: break;
    }
    this.shields.onEvent(e);       // [C144] shield hits / downs, arm shield blocks, deflects -> bubbles, domes
    this.steelfront?.onEvent(e);   // [C123] structure hits / falls / tower shots, SHOT_SPENT -> effects
    if (this.monsters) this.onDefenseEvent(e, me);
  }

  /**
   * [C88 QA] Own shots of the tick: the GLB flash at the barrel posed this frame, only when the barrel is in view (an arm
   * still coming up gets none); it replaces the arm's box flash (hideFlash, review D6). A flamethrower's cone starts at
   * the sim muzzle while the barrel is out of view.
   */
  #ownShotFx() {
    const wfx = this.effects.weaponFx;
    const pend = this.ownFxPend;
    let any = false;
    for (let i = 0; i < pend.length; i++) any = any || pend[i] === 1;
    if (!any) return;
    this.camera.getWorldDirection(_fxDir);
    for (let i = 0; i < pend.length; i++) {
      if (pend[i] !== 1) continue;
      pend[i] = 0;
      let pos = null;
      if (this.arms.muzzleWorld(i, _fxPos)) {
        _fxNdc.copy(_fxPos).project(this.camera);
        const lim = WEAPON_FX.ownFlashNdcMax;
        if (_fxNdc.z > -1 && _fxNdc.z < 1 && Math.abs(_fxNdc.x) <= lim && Math.abs(_fxNdc.y) <= lim) pos = _fxPos;
      }
      const s = this.ownFxSim;
      if (wfx.ownShot(this.ownFxArm[i], s[i * 3], s[i * 3 + 1], s[i * 3 + 2], pos, _fxDir) && pos) this.arms.hideFlash?.(i);
    }
  }

  /** [C25] Defense events: monsters / portals / building react; strikes on (or near) the own mech jolt the cockpit */
  onDefenseEvent(e, me) {
    this.monsters.onEvent(e);
    this.leapMarkers?.onEvent(e);    // [C107]
    this.defenseScene?.onEvent(e);   // [C105] none in Monster Hunter
    this.structures?.onEvent(e);     // [C76]
    this.crystals?.onEvent(e);
    this.buildControl?.onEvent(e);
    const fx = this.cfg.fx;
    switch (e.type) {
      case EV.MONSTER_ATTACK: {
        if (e.b >= -1) this.effects.burst(e.x, e.y, e.z, fx.sparksPerMelee);   // hit a mech (>= 0) / the building (-1)
        const m = this.sim.monsters.list[e.a];
        const t = m ? this.sim.world.defense.types[m.type] : null;
        // an area strike (boss) shakes everyone near it; any strike on the own mech shakes the cockpit
        let near = false;
        // an area strike sends one event per body it hit: the dust / shake once per monster and tick
        const first = e.a !== this.slamSlot || this.sim.tick !== this.slamTick;
        this.slamSlot = e.a; this.slamTick = this.sim.tick;
        if (t?.attack.area && first) {
          const p = this.sim.player;
          const reach = (m.radius + t.attack.range) * DEFENSE_VIEW.slamShakeReachShare;
          near = (p.x - m.x) * (p.x - m.x) + (p.z - m.z) * (p.z - m.z) <= reach * reach;
          this.effects.smoke(m.x, 0.5, m.z, DEFENSE_VIEW.slamDust, DEFENSE_VIEW.slamDustSize);
        }
        // [C109] a bite while holding the own mech (v & HUNT_HOOK.HOLD, every bitePeriod): a shorter jolt (biteShakeShare)
        const hold = e.b === me && this.pinView && (Math.round(e.v) & HUNT_HOOK.HOLD) !== 0;
        if (hold) this.shakeTimer = Math.max(this.shakeTimer, this.cfg.view.shakeSeconds * this.pinView.biteShakeShare);
        else if (near || e.b === me) this.shakeTimer = this.cfg.view.shakeSeconds;
        break;
      }
      case EV.MONSTER_BLOCKED:
        this.effects.burst(e.x, e.y, e.z, fx.sparksPerShield);
        if (e.a === me) { this.shakeTimer = this.cfg.view.shakeSeconds * DEFENSE_VIEW.blockedShakeShare; this.arms.onHit(); }
        break;
      case EV.MONSTER_LAND: this.onMonsterLand(e); break;   // [C107]
      default: break;
    }
  }

  /**
   * [C107] A Monster Hunter monster landed from a leap (e: x, z, c = radius, v = 1 in the shallow water): dust on the sand
   * or a splash in the shallows (x the effect density), the cockpit shakes by the distance - full at the centre, none at
   * radius x landShakeRadiusShare (the existing shake, ARENA_VIEW.shakeSeconds x the share; a stronger one stays)
   */
  onMonsterLand(e) {
    const hv = this.hunterView;
    if (!hv) return;
    const m = this.sim.monsters.list[e.a];
    const t = m ? this.sim.world.defense.types[m.type] : null;
    const size = t ? Math.max(1, m.height / DEFENSE_VIEW.fxRefHeight) : 1;   // [C115] its real height (by the wave)
    if (e.v === 1) {
      this.effects.splat(e.x, hv.fxHeight, e.z, hv.landSplash, this.splashColor, size);
    } else this.effects.smoke(e.x, hv.fxHeight, e.z, hv.landDust, hv.landDustSize * size);
    this.effects.burst(e.x, hv.fxHeight, e.z, hv.landSparks);
    const p = this.sim.player;
    if (!p || !p.alive) return;
    const far = Math.max(1e-3, e.c * hv.landShakeRadiusShare);
    const dx = p.x - e.x, dz = p.z - e.z;
    const k = 1 - Math.sqrt(dx * dx + dz * dz) / far;
    if (k <= 0) return;
    const s = this.cfg.view.shakeSeconds * k;
    if (s > this.shakeTimer) this.shakeTimer = s;
  }

  /**
   * Projects the other living enemy mechs to the screen for the HUD markers (this.markers[mech index]): on = in front of
   * the camera, on screen and in line of sight (re-checked every markerLosSeconds through the static world). Teammates
   * (team match, block C4b) get no marker, so they cannot be tapped to lock either.
   */
  updateMarkers(dt, alpha) {
    const sim = this.sim;
    const v = this.cfg.view;
    const cam = this.camera;
    this.losTimer -= dt;
    const checkLos = this.losTimer <= 0;
    if (checkLos) this.losTimer = v.markerLosSeconds;
    const ex = cam.position.x, ey = cam.position.y, ez = cam.position.z;
    // [C86] the own Recon torso (detection) shows enemies within its radius (+ body radius) through walls
    const det = detectRadius(sim.world.act, sim.player);
    const detR = det > 0 ? det + sim.rules.mech.radius : 0;
    for (let i = 0; i < sim.mechs.length; i++) {
      const mk = this.markers[i];
      const m = sim.mechs[i];
      mk.on = false;
      if (i === sim.playerIndex || !m.alive || m.team === sim.player.team) continue;
      if (hiddenFrom(m, sim.player.team)) continue;   // [C86] cloaked (and not revealed by a detector): no marker
      if (this.sfFog && !this.sfFog.mechShown(i)) continue;   // [C144 / C142] Steelfront fog of war: no marker for an unseen enemy
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      // [C68] core on the bunker floor / ramp; [C86] + its height over it (a jump, a roof)
      const y = m.def.aimY + groundAt(sim.world.arena, x, z) + lerp(m.prevAlt, m.alt, alpha);
      if (checkLos) {
        this.markerLos[i] = castSegment(sim, ex, ey, ez, x, y, z, TEAM.NONE, this.losHit) ? 0 : 1;
      }
      const detected = detR > 0 && (x - sim.player.x) * (x - sim.player.x) + (z - sim.player.z) * (z - sim.player.z) <= detR * detR;
      if (!this.markerLos[i] && !detected) continue;
      _v.set(x, y, z).project(cam);
      if (!this.#lensProject(_v)) continue;
      const dist = Math.hypot(x - ex, y - ey, z - ez);
      mk.on = true;
      mk.x = (_v.x + 1) * 0.5 * this.width;
      mk.y = (1 - _v.y) * 0.5 * this.height;
      mk.dist = dist;
      mk.pxPerM = dist > 0 ? (this.focalPx * _lp.scale) / dist : 0;
    }
    if (this.monsters) this.updateMonsterMarker(alpha);
  }

  /**
   * [C95] Brackets of the campaign vehicles (markers.vehicles[vehicle index]): every living vehicle in front of the camera,
   * on screen, within VEHICLE_HUD.maxDistance and in line of sight (re-checked every VEHICLE_HUD.losSeconds); the side
   * (enemy / ally / escort / neutral) was fixed at the start. HudCombat draws them; they cannot be tapped to lock.
   */
  updateVehicleMarkers(dt, alpha) {
    const list = this.markers.vehicles;
    if (!list) return;
    const sim = this.sim;
    const H = VEHICLE_HUD;
    const cam = this.camera;
    this.vehicleLosTimer -= dt;
    const checkLos = this.vehicleLosTimer <= 0;
    if (checkLos) this.vehicleLosTimer = H.losSeconds;
    const ex = cam.position.x, ey = cam.position.y, ez = cam.position.z;
    const vs = sim.vehicles.list;
    for (let i = 0; i < list.length; i++) {
      const mk = list[i];
      const v = vs[i];
      mk.on = false;
      if (!v.alive || v.offstage) continue;
      if (this.sfFog && !this.sfFog.unitShown(i)) continue;   // [C144 / C142] Steelfront fog of war: no bracket under the fog
      if (v.team !== mk.team || (v.neutral === true) !== mk.neutral) {   // [C95 review] a `side` action switched it
        mk.team = v.team;
        mk.neutral = v.neutral === true;
        mk.side = vehicleSide(sim, v, this.vehicleEscort);
      }
      const x = lerp(v.prevX, v.x, alpha);
      const z = lerp(v.prevZ, v.z, alpha);
      const y = (v.air ? lerp(v.prevY, v.y, alpha) : v.y) + v.def.aimY;   // [C97] an aircraft's height moves
      const dist = Math.hypot(x - ex, y - ey, z - ez);
      if (dist > (v.air ? AIRCRAFT_HUD.maxDistance : H.maxDistance)) continue;
      if (checkLos) this.vehicleLos[i] = castSegment(sim, ex, ey, ez, x, y, z, TEAM.NONE, this.losHit) ? 0 : 1;
      if (!this.vehicleLos[i]) continue;
      _v.set(x, y, z).project(cam);
      if (!this.#lensProject(_v)) continue;
      mk.on = true;
      mk.x = (_v.x + 1) * 0.5 * this.width;
      mk.y = (1 - _v.y) * 0.5 * this.height;
      mk.dist = dist;
      mk.pxPerM = dist > 0 ? (this.focalPx * _lp.scale) / dist : 0;
    }
  }

  /** [C95] No vehicle bracket (flyover, cutscene, on foot, spectating) */
  #clearVehicleMarkers() {
    const list = this.markers.vehicles;
    if (list) for (let i = 0; i < list.length; i++) list[i].on = false;
  }

  /** [C64] Lens strength of the settings to the pass (same value = nothing); true while the curve is drawn */
  #lensOn() {
    // [C103] coordinator 2026-12-13: no curve in the flyover (renderIntro) nor a campaign cutscene (C92): no cockpit glass
    // there (also keeps the cutscene's animated fov away from the target size). The target stays allocated meanwhile.
    if (this.introOn || this.cutsceneOn) return false;
    // [C103] the camera's fov also changes without a resize (on foot): same values = nothing
    this.lens.setView(this.camera.fov, this.camera.aspect);
    return this.lens.setStrength(this.controls.lens ?? LENS.defaultStrength);
  }

  /** [C103] Camera for view-side culling: the overscan view while the curve is drawn, else the camera itself */
  #cullCamera() {
    return this.#lensOn() ? this.lens.cullCamera(this.camera) : this.camera;
  }

  /**
   * [C64] A projected point (rectilinear NDC in v, from Vector3.project) moved to where the curved picture shows it, the
   * local scale in _lp.scale (1 without the curve). False = behind the camera or off screen.
   */
  #lensProject(v) {
    _lp.scale = 1;
    if (v.z < -1 || v.z > 1) return false;
    if (this.#lensOn()) {
      this.lens.mapNdc(v.x, v.y, _lp);
      v.x = _lp.x;
      v.y = _lp.y;
    }
    return v.x >= -1 && v.x <= 1 && v.y >= -1 && v.y <= 1;
  }

  /**
   * [C82 review] Which mechs get a name tag (names per mech index, a non-empty string = yes; Arena passes the same list
   * as hud.setNameplates). Call on change only (start / a new round). Nobody = updateNameplates is skipped.
   */
  setNameplateMask(names) {
    let any = false;
    for (let i = 0; i < this.tagWanted.length; i++) {
      const on = Array.isArray(names) && typeof names[i] === 'string' && names[i].trim() !== '';
      this.tagWanted[i] = on ? 1 : 0;
      if (on) any = true;
      else this.markers[i].tag = false;
    }
    this.nameplates = any;
  }

  /**
   * [C82] Only while some mech carries a name (this.nameplates, setNameplateMask): anchors of the pilot name tags over the other living allies (markers[i].tag /
   * tagX / tagY / tagDist, CSS px): a point nameplateAboveM over the mech's top, on screen (through the lens curve) and
   * in line of sight like the enemy markers. Never over the own mech, nor over the watched one while spectating, nor
   * from the solo building overview. Which allies get a name is HudCombat's (bots: none).
   */
  updateNameplates(dt, alpha) {
    const sim = this.sim;
    const v = this.cfg.view;
    const cam = this.camera;
    this.tagLosTimer -= dt;
    const checkLos = this.tagLosTimer <= 0;
    if (checkLos) this.tagLosTimer = v.markerLosSeconds;
    const ex = cam.position.x, ey = cam.position.y, ez = cam.position.z;
    const above = sim.rules.mech.height + v.nameplateAboveM;
    const team = sim.player.team;
    for (let i = 0; i < sim.mechs.length; i++) {
      const mk = this.markers[i];
      const m = sim.mechs[i];
      mk.tag = false;
      if (!this.tagWanted[i] || this.overview || i === sim.playerIndex || i === this.spectate || !m.alive || m.team !== team) continue;
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      const y = above + groundAt(sim.world.arena, x, z);   // [C68] bunker floor (a lift ride is never alive)
      if (checkLos) this.tagLos[i] = castSegment(sim, ex, ey, ez, x, y, z, TEAM.NONE, this.losHit) ? 0 : 1;
      if (!this.tagLos[i]) continue;
      _v.set(x, y, z).project(cam);
      if (!this.#lensProject(_v)) continue;
      mk.tag = true;
      mk.tagX = (_v.x + 1) * 0.5 * this.width;
      mk.tagY = (1 - _v.y) * 0.5 * this.height;
      mk.tagDist = Math.hypot(x - ex, y - ey, z - ez);
    }
  }

  /**
   * [C109] Anchors of the "knocked down" icon over the other living allies lying under a monster (markers[i].pin /
   * pinX / pinY, CSS px): the view's pin.iconAboveM over the mech's top, on screen (through the lens curve); no line of
   * sight test (the icon calls for help through walls). Never over the own mech nor from the solo building overview.
   */
  updatePinMarkers(alpha) {
    const sim = this.sim;
    const cam = this.camera;
    const above = sim.rules.mech.height + (this.pinView?.iconAboveM ?? 0);
    const team = sim.player.team;
    for (let i = 0; i < sim.mechs.length; i++) {
      const mk = this.markers[i];
      const m = sim.mechs[i];
      mk.pin = false;
      if (this.overview || i === sim.playerIndex || !m.alive || !(m.downed > 0) || m.team !== team) continue;
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      _v.set(x, above + groundAt(sim.world.arena, x, z), z).project(cam);
      if (_v.z > 1 || !this.#lensProject(_v)) continue;   // behind the camera
      mk.pin = true;
      mk.pinX = (_v.x + 1) * 0.5 * this.width;
      mk.pinY = (1 - _v.y) * 0.5 * this.height;
    }
  }

  /** [C25] The locked monster's bracket (markers[monsterMarkerIndex]): projected aim point while the lock holds */
  updateMonsterMarker(alpha) {
    const mk = this.markers[this.monsterMarkerIndex];
    mk.on = false;
    const p = this.sim.player;
    if (!p.alive || p.lockState === LOCK.NONE || !isMonsterRef(p.lockTarget)) return;
    const slot = monsterSlot(this.sim, monsterIdOf(p.lockTarget));
    if (slot < 0) return;
    const m = this.sim.monsters.list[slot];
    if (m.state === MONSTER_STATE.DYING) return;
    const x = lerp(m.prevX, m.x, alpha);
    const z = lerp(m.prevZ, m.z, alpha);
    const y = monsterAimY(this.sim, m);
    _v.set(x, y, z).project(this.camera);
    if (!this.#lensProject(_v)) return;   // [C64] through the curve like the picture
    const cam = this.camera.position;
    const dist = Math.hypot(x - cam.x, y - cam.y, z - cam.z);
    mk.on = true;
    mk.x = (_v.x + 1) * 0.5 * this.width;
    mk.y = (1 - _v.y) * 0.5 * this.height;
    mk.dist = dist;
    mk.pxPerM = dist > 0 ? (this.focalPx * _lp.scale) / dist : 0;
    mk.height = m.height;
  }

  /**
   * Offset of the aim target from the crosshair in CSS px (HUD marker); written into out { markerX, markerY }.
   * [C64] The angle offsets (tan units) go through the curve like the picture.
   */
  aimMarker(controller, out) {
    let x = -Math.tan(controller.aimLeadYaw);
    let y = -Math.tan(controller.desiredPitch - controller.pitch);
    if (this.#lensOn()) {
      this.lens.mapTan(x, y, _lp);
      x = _lp.x;
      y = _lp.y;
    }
    out.markerX = x * this.focalPx;
    out.markerY = y * this.focalPx;
    return out;
  }

  /**
   * Draws one frame.
   * @param {number} dt       frame seconds
   * @param {number} alpha    0..1 = accumulator / tick: targets and projectiles interpolate between the previous and the
   *                          current tick; the player's own mech is shown at the present (extrapolated by alpha)
   * @param {object} aim      predicted { torsoYaw (world), pitch } (PlayerController)
   * @param {object} levers   { moveY, turnX, aimX, aimY, fireLeft, fireRight, center } for the console
   */
  render(dt, alpha, aim, levers) {
    const v = this.cfg.view;
    const p = this.sim.player;
    // [C21] round over: the simulation no longer steps (prev* stay one tick behind, speeds frozen) while the drivers'
    // alpha still runs 0..1 every tick - the extrapolated own eye and the interpolated world jumped back and forth and
    // the walk bob kept rocking ("the map wobbles" after the round end). The frozen state is drawn as it is.
    const frozen = this.sim.phase !== PHASE.PLAYING;
    if (frozen) alpha = 1;
    // own mech at the present like the predicted legs: last tick's displacement carried on (no jitter at walls)
    const x = frozen ? p.x : p.x + (p.x - p.prevX) * alpha;
    const z = frozen ? p.z : p.z + (p.z - p.prevZ) * alpha;
    // [C109] own mech knocked down (Monster Hunter): the cockpit tilts by lieOf (C111: up to a tall head, down to a low
    // one - monsters.js holdPose; smoothstep over the view's
    // lieBlendSeconds; the simulation adds the same lie to the aim pitch), the torso stays within twistLimit of the legs
    // (a safety net only: PlayerController clamps its predicted aim the same way)
    const pin = this.pin;
    const downed = !!pin && p.alive && p.downed > 0;
    if (pin && !frozen) {
      const bs = this.pinView?.lieBlendSeconds ?? 0;
      this.pinLie = bs > 0 ? approach(this.pinLie, downed ? 1 : 0, dt / bs) : (downed ? 1 : 0);
    }
    const lieK = this.pinLie * this.pinLie * (3 - 2 * this.pinLie);
    if (downed) this.pinLieRad = lieOf(this.sim, p);   // [C109 C111] the type's tilt (mech.pinLie; the sim adds the same)
    const aimPitch = pin ? aim.pitch + this.pinLieRad * lieK : aim.pitch;
    const torsoYaw = downed ? clampAngleAround(aim.torsoYaw, p.legYaw, twistLimit(this.sim, p)) : aim.torsoYaw;
    eyePosition(x, z, torsoYaw, this.cfg.mech, _eye, this.sim.world.arena);   // [C68] eye on the bunker floor / ramp
    _eye.y += this.liftOffset(p, frozen ? 0 : alpha);   // [C67] own lift ride: the eye rises with the platform
    _eye.y += frozen ? p.alt : lerp(p.prevAlt, p.alt, alpha);   // [C86] jetpack / hop / a roof: the eye rises with the mech
    if (lieK > 0) _eye.y -= (this.pinView?.eyeDropM ?? 0) * lieK;   // [C109] lying: the eye sinks with the body
    // [C86] own landing: a short dip of the cockpit, x the walk bob setting (the camera motion setting)
    let landDip = 0;
    if (this.landTimer > 0) {
      this.landTimer -= dt;
      landDip = this.landShake * clamp(this.controls.walkBob, 0, 1) * Math.max(0, this.landTimer / ACTIVE_VIEW.landShakeSeconds);
    }
    _eye.y -= landDip;

    // walk bob (settings.controls.walkBob): a dip per step, slight roll; [C86] none while a jump / charge / fall moves it
    const airborne = p.actMove !== ACT_MOVE.NONE || p.vy !== 0;
    const speed = frozen || airborne ? 0 : Math.hypot(p.speed, p.strafeSpeed);   // walking and side-stepping both bob
    this.bobPhase += (speed * dt * Math.PI) / v.bobStepLength;
    // the gyroscope aims with the phone: a bobbing view would fight the tilt (block C4); [C47] not when it walks (tilt = legs)
    const gyroDamp = this.controls.gyroMode && this.controls.gyroMode !== 'off' && this.controls.gyroTarget !== 'walk'
      ? v.gyroBobDamp : 1;
    let amp = clamp(this.controls.walkBob, 0, 1) * clamp(speed / v.bobSpeedRef, 0, 1) * gyroDamp;
    this.bobY = -Math.abs(Math.sin(this.bobPhase)) * v.bobHeight * amp;
    let roll = Math.sin(this.bobPhase) * v.bobRollDeg * DEG_TO_RAD * amp;
    // [C84] hover legs (own animated mech, AnimArms.hover): no steps - a slow hover, same setting / gyroscope damping
    if (this.arms?.hover === true) {
      const H = HOVER_VIEW;
      if (!frozen) this.hoverTime += dt;   // no wrap: the two sines have different periods (a double lasts for ages)
      const k = clamp(this.controls.walkBob, 0, 1) * gyroDamp;
      const ph = (2 * Math.PI * this.hoverTime) / H.bobPeriod;
      this.bobY = Math.sin(ph) * H.bobHeight * k;
      roll = Math.sin(ph / H.rollPeriodShare) * H.rollDeg * DEG_TO_RAD * k;
      amp = 0;   // the arms' walk sway (ArmsView) stays still
    }

    let sx = 0, sy = 0, sz = 0;
    if (this.shakeTimer > 0) {
      this.shakeTimer -= dt;
      const s = v.shakeMeters * Math.max(0, this.shakeTimer / v.shakeSeconds);
      sx = this.rng.range(-s, s); sy = this.rng.range(-s, s); sz = this.rng.range(-s, s);
    }
    // [C112] own mech dragged by tentacles (Monster Hunter pull, p.pulledBy): the cockpit shudders (pullShakeM at
    // pullShakeHz) and leans towards the monster that drags it (pullLeanDeg x the side share of its direction)
    const sv = this.hunterView?.sig;
    if (p.pulledBy < 0) this.pullTime = 0;   // [C112 review] each drag starts its shudder anew
    if (sv && p.alive && p.pulledBy >= 0 && !frozen) {
      const mo = this.sim.monsters.list[p.pulledBy];
      if (mo && mo.alive) {
        this.pullTime += dt;
        const w = Math.sin(this.pullTime * 2 * Math.PI * sv.pullShakeHz);
        sx += w * sv.pullShakeM; sy += Math.abs(w) * sv.pullShakeM * sv.pullShakeUpShare;
        const dx = mo.x - x, dz = mo.z - z;
        const dl = Math.hypot(dx, dz);
        if (dl > 1e-3) {   // the right axis of the torso (cos, -sin): + = the monster to the right
          const side = (Math.cos(torsoYaw) * dx - Math.sin(torsoYaw) * dz) / dl;
          roll -= side * sv.pullLeanDeg * DEG_TO_RAD;
        }
      }
    }
    this.recoil *= Math.exp(-v.recoilReturnPerSec * dt);

    // own mech destroyed: the cockpit sinks and rolls over
    let dropY = 0, deathRoll = 0, deathPitch = 0;
    // [C25] respawned (Defense): the next death sinks from the start again. [C67] a mech riding up its lift is not a
    // wreck (the sim keeps alive = false during the ride): no sinking / rolling over - that was the crooked view on arrival
    if (p.alive || p.arriving > 0) this.deathTime = 0;
    else {
      this.deathTime += dt;
      const t = clamp(this.deathTime / v.deathSeconds, 0, 1);
      const e = t * t * (3 - 2 * t);
      dropY = v.deathDrop * e;
      deathRoll = v.deathRollDeg * DEG_TO_RAD * e;
      deathPitch = v.deathPitchDeg * DEG_TO_RAD * e;
    }

    // [C25] solo Defense: after the own wreck sank, the building from above until the respawn (nobody to watch)
    const ov = DEFENSE_SCENE.overview;
    this.setOverview(this.monsters !== null && !p.alive && this.spectate < 0 && !frozen && !!this.sim.core
      && this.deathTime >= v.deathSeconds + ov.afterDeathSeconds);
    if (this.spectate >= 0) {
      this.spectatorCamera(dt, alpha);   // [C20] the own mech is a wreck: chase camera behind the watched mech
    } else if (this.overview) {
      this.overviewCamera(dt);
    } else {
      // [C58] animated own arms: pose the own mech first; the cabin follows its torso motion by cabinMotion (setting)
      this.#ensureAnimArms();
      const cab = this.cabin;
      const animated = this.arms.animated === true;
      if (animated) {
        const share = this.controls.cabinMotion ?? COCKPIT_ARMS.anim.cabinMotion;
        this.arms.pose(dt, alpha, p, frozen, _eye, torsoYaw, aimPitch, clamp(share, 0, 1) * gyroDamp, cab);
      } else { cab.x = 0; cab.y = 0; cab.z = 0; }
      this.camera.position.set(_eye.x + sx + cab.x, _eye.y + this.bobY + sy - dropY + cab.y, _eye.z + sz + cab.z);
      // [C113] a roar's aim sway (Monster Hunter ranged signature, p.sway > 0 only): the view follows the simulation's sway
      // (aim.js aimSway) x swayViewShare, so the crosshair stays where the shots go
      let swayYaw = 0, swayPitch = 0;
      const rv = this.hunterView?.ranged;
      if (rv && p.alive && p.sway > 0) {
        const nv = this.sim.netView;   // [C113 round 2] a network client: the own mech runs on the predictor's tick
        aimSway(this.sim, p, _sway, nv && nv.ownTick > 0 ? nv.ownTick : this.sim.tick);
        swayYaw = _sway.yaw * rv.swayViewShare; swayPitch = _sway.pitch * rv.swayViewShare;
      }
      this.camera.rotation.set(aimPitch + this.recoil + deathPitch + swayPitch, torsoYaw + swayYaw, roll + deathRoll);
      if (animated) this.camera.quaternion.premultiply(cab.q);
      this.frame.setBob(this.bobY, v.bobFrameFactor);
      this.camera.updateMatrixWorld();

      // own arms: follow the camera, sway with the walk / torso turn, react to beams and lost arm parts
      const mo = this.armMotion;
      mo.bobPhase = this.bobPhase;
      mo.bobAmp = amp;
      mo.yawRate = Number.isNaN(this.prevYaw) || dt <= 0 ? 0 : angleDiff(this.prevYaw, torsoYaw) / dt;
      this.prevYaw = torsoYaw;
      // [C65] the rear camera at the own eye (no bob / shake / cabin motion), torso + 180 deg; counts the refresh frame
      const re = this.rearEye;
      re.x = _eye.x; re.y = _eye.y; re.z = _eye.z; re.yaw = torsoYaw; re.set = true;
      this.rear?.pose(_eye.x, _eye.y, _eye.z, torsoYaw);
      this.updateArms(dt, p, x, z, torsoYaw, aimPitch);
    }

    this.targets.update(dt, alpha);
    this.mechs.update(dt, alpha, this.#cullCamera());   // [C103] the overscan edge counts as on screen
    this.vehicles?.update(dt, alpha, frozen, this.camera);   // [C95]; [C102] camera = GLB LOD distance
    this.aircraft?.update(dt, alpha, frozen, this.camera);   // [C97]
    this.mechs.emitLandings(this.effects, this.cfg.fx.sparksPerWreck, this.cfg.mech.eyeHeight);   // [C84] hover wrecks
    if (this.sim.defense) this.mechs.emitSparks(frozen ? 0 : dt, this.effects);   // [C60] broken arms, servicing mechs
    this.mechs.emitFlames(frozen ? 0 : dt, this.effects);   // [C86] jet flame under flying jetpack mechs
    if (this.monsters) {   // [C25]
      // [C65] a shown rear view also draws the monsters behind: no frustum culling / LOD by the world camera meanwhile
      // (MonstersView: camera null = all monsters, full detail). Next step: MonstersView takes both cameras.
      // [C103] with the lens: cull against the overscan view (the curved screen's edges show more than the camera)
      this.monsters.update(dt, alpha, this.rear?.shown ? null : this.#cullCamera(), frozen);
      this.defenseScene?.update(dt, frozen);   // [C105] none in Monster Hunter
      this.leapMarkers?.update(dt, frozen);    // [C107]
    }
    if (this.buildControl) {   // [C76] hologram / context target from the own eye (not as a spectator or from the overview)
      if (this.spectate < 0 && !this.overview) this.buildControl.aim(_eye.x, _eye.y, _eye.z, torsoYaw, aimPitch);
      else this.buildControl.clearAim();
      this.buildPreview.update(alpha);
    }
    this.structures?.update(dt, frozen);
    this.crystals?.update(dt, frozen);
    this.bunkerView?.update(dt);   // [C68] lift platforms, barrier shimmer / flashes
    this.steelfront?.update(dt, alpha, this.camera);   // [C123]; [C142] fog frame without waves
    this.#updateMapMarkers(dt);    // [C79] first countdown: portal columns, path arrows, ring round the building
    this.mission?.update(dt, this.camera);   // [C92] campaign objective column / ring; [C98 QA2] fades around the camera
    this.dust?.update(dt, this.camera);   // [C99] storm dust round the camera (the weather blows on while the round waits)
    this.shields.update(dt, alpha, this.camera, this.#frameShown());   // [C144] own bubble round the camera in the cockpit
    this.effects.update(dt, alpha);
    // [C20] nothing to lock as a spectator ([C25] nor from the building overview)
    if (this.spectate >= 0 || this.overview) { for (const mk of this.markers) mk.on = false; this.#clearVehicleMarkers(); }
    else { this.updateMarkers(dt, alpha); this.updateVehicleMarkers(dt, alpha); }   // [C95] vehicle brackets
    if (this.nameplates) this.updateNameplates(dt, alpha);   // [C82] co-op name tags (spectating too)
    if (this.pin) this.updatePinMarkers(alpha);   // [C109] knocked-down allies
    if (this.console.visible) {   // [C32] mask console's missile lights (ready missiles, else weapon arms ready)
      this.console.setMissiles(missileReadout(this.sim.player, this.missiles).ready);
    }
    this.console.update(dt, levers);
    // [C149 round 2] a shot's hits and its FIRE always come in one batch of events (one frame): nothing older may end a trace
    this.rayHit.on = false;
    this.draw();
  }

  /**
   * [C20] Chase camera behind the watched mech's torso (interpolated like MechsView draws it), pulled in front of a wall
   * / obstacle between the mech and the camera, following smoothly (a new mech snaps), looking at the torso.
   */
  spectatorCamera(dt, alpha) {
    const c = this.cfg.spectate;
    const m = this.sim.mechs[this.spectate];
    const x = lerp(m.prevX, m.x, alpha);
    const z = lerp(m.prevZ, m.z, alpha);
    const yaw = lerpAngle(m.prevLegYaw + m.prevTwist, m.legYaw + m.twist, alpha);
    const snap = this.specSnap || dt <= 0;
    this.specYaw = snap ? yaw : lerpAngle(this.specYaw, yaw, 1 - Math.exp(-c.yawFollowRate * dt));
    // [C53] under a ceiling (bunker) camera and look point stay ceilingMargin below it (the cast below catches the slab too)
    const ceiling = this.sim.world.arena.ceiling;
    const top = ceiling ? ceiling - c.ceilingMargin : Infinity;
    const ly = Math.min(c.lookHeight, top);
    let cx = x + Math.sin(this.specYaw) * c.chaseDistance;   // behind = against the facing (-sin, -cos)
    let cy = Math.min(c.chaseHeight, top);
    let cz = z + Math.cos(this.specYaw) * c.chaseDistance;
    const hit = this.specHit;
    if (castSegment(this.sim, x, ly, z, cx, cy, cz, TEAM.NONE, hit)) {
      const k = Math.max(c.minDistance, hit.t * c.chaseDistance - c.wallMargin) / c.chaseDistance;
      cx = x + (cx - x) * k; cy = ly + (cy - ly) * k; cz = z + (cz - z) * k;
    }
    if (snap) {
      this.specX = cx; this.specY = cy; this.specZ = cz;
      this.specSnap = false;
    } else {
      const f = 1 - Math.exp(-c.followRate * dt);
      this.specX += (cx - this.specX) * f;
      this.specY += (cy - this.specY) * f;
      this.specZ += (cz - this.specZ) * f;
    }
    const dx = x - this.specX, dz = z - this.specZ;
    this.camera.position.set(this.specX, this.specY, this.specZ);
    this.camera.rotation.set(Math.atan2(ly - this.specY, Math.hypot(dx, dz)), yawOf(dx, dz), 0);
    this.camera.updateMatrixWorld();
  }

  /** [C25] Slow orbit around the building, looking at it (solo Defense, waiting for the respawn) */
  overviewCamera(dt) {
    const ov = DEFENSE_SCENE.overview;
    const core = this.sim.core;
    if (this.specSnap) {   // start behind the own wreck, as seen from the building
      const p = this.sim.player;
      this.overviewYaw = Math.atan2(p.x - core.x, p.z - core.z);
      this.specSnap = false;
    }
    this.overviewYaw += ov.orbitDegPerSec * DEG_TO_RAD * dt;
    const cx = core.x + Math.sin(this.overviewYaw) * ov.distance;
    const cz = core.z + Math.cos(this.overviewYaw) * ov.distance;
    const ly = core.h * ov.lookShare;
    const ceiling = this.sim.world.arena.ceiling;   // [C53] a Defense map with a ceiling: orbit under it
    const cy = ceiling ? Math.min(ov.height, ceiling - (this.cfg.spectate?.ceilingMargin ?? 0)) : ov.height;
    this.camera.position.set(cx, cy, cz);
    this.camera.rotation.set(Math.atan2(ly - cy, ov.distance), yawOf(core.x - cx, core.z - cz), 0);
    this.camera.updateMatrixWorld();
  }

  /**
   * Arms of the own mech for this frame (camera matrix already final): beams, shot-off arms (sparks at the elbow), the
   * procedural motion, then the barrel offsets for EffectsView (viewmodel muzzle - simulation muzzle, per mount).
   */
  updateArms(dt, p, x, z, torsoYaw, pitch) {
    const arms = this.arms;
    const mounts = p.def.mounts;
    arms.syncToCamera();
    this.armBeam.fill(0);
    for (let i = 0; i < p.arms.length; i++) if (p.arms[i].beamOn) this.armBeam[p.arms[i].mount.index] = 1;
    for (let i = 0; i < arms.arms.length; i++) {
      arms.setBeam(i, this.armBeam[i] === 1);
      const mt = mounts[i];
      // [C60] Defense (armsBreak): an arm at 0 HP breaks (stays, hangs) instead of being shot off
      const lost = !!mt && p.partHp[mt.part] <= 0 && p.armsBreak !== true;
      if (arms.setLost(i, lost)) {
        const at = arms.lostAt;
        this.effects.burst(at.x, at.y, at.z, COCKPIT_ARMS.lostSparks);
      }
      arms.setBroken(i, !!mt && isArmBroken(p, mt.part));
      arms.setRaise(i, 0);     // [C13] shield / empty mounts (no sim arm) hang along the body
      arms.setWindup(i, -1);
    }
    // [C13] raise and fist wind-up from the simulation's arms; a shot within the hold time counts as raised too
    // (a client whose snapshots do not carry arm.raise yet still sees the arm up while it fires)
    const sim = this.sim;
    const hold = sim.world.armRaise?.holdSeconds ?? 0;
    for (let i = 0; i < p.arms.length; i++) {
      const arm = p.arms[i];
      const recent = arm.firedTick >= 0 && (sim.tick - arm.firedTick) * sim.dt < hold;
      arms.setRaise(arm.mount.index, recent ? 1 : (arm.raise ?? 0));
      const ws = arm.weapon.windupSeconds;
      if (ws > 0 && arm.swingTimer >= 0) arms.setWindup(arm.mount.index, 1 - arm.swingTimer / ws);
    }
    // [C108] a raised arm shield: the grey ArmsView lifts that arm into its front (aiming) pose with the raise; AnimArms
    // ignores setRaise and poses the shield itself from mech.shieldUp (data/animation.json shield.procedural.cockpit)
    if (p.def.hasShieldRaise && p.shieldUp) {
      for (let i = 0; i < mounts.length && i < arms.arms.length; i++) {
        if (mounts[i].shieldRaise && p.shieldUp[i] > 0) arms.setRaise(i, p.shieldUp[i]);
      }
    }
    arms.update(dt, this.armMotion);
    this.#ownShotFx();   // [C88 QA] after the pose: the flash at the barrel of this frame
    if (p.armsBreak === true) {   // [C60] a broken arm sparks now and then (only while the own mech lives)
      for (let i = 0; i < arms.arms.length; i++) {
        if (p.alive && arms.brokenSpark(i, dt, _v)) this.effects.burst(_v.x, _v.y, _v.z, COCKPIT_ARMS.broken.sparks);
      }
    }

    eyePosition(x, z, torsoYaw, this.cfg.mech, _eye, this.sim.world.arena);   // [C68] eye on the bunker floor / ramp
    _eye.y += p.alt;   // [C86] the sim's muzzle eye (aim.js) stands at the mech's height over the ground too
    const off = this.muzzleOffsets;
    for (let i = 0; i < arms.arms.length; i++) {
      const mt = mounts[i];
      if (!mt || !arms.muzzleWorld(i, _v)) { off[i * 3] = off[i * 3 + 1] = off[i * 3 + 2] = 0; continue; }
      torsoToWorld(mt.muzzle.x, mt.muzzle.y, mt.muzzle.z, torsoYaw, pitch, _sm);
      off[i * 3] = _v.x - (_eye.x + _sm.x);
      off[i * 3 + 1] = _v.y - (_eye.y + _sm.y);
      off[i * 3 + 2] = _v.z - (_eye.z + _sm.z);
    }
    this.effects.setOwnMuzzles(off, torsoYaw, x, z, COCKPIT_ARMS.tracerConvergeM);
  }

  /**
   * [C58] Model type of the own arms: the view option (models.ownType), else the loaded type whose catalog race is the
   * cockpit's faction, else COCKPIT_ARMS.anim.fallbackType. null while the catalog / some mech type is still loading
   * (the faction's type might be the one still on its way).
   * [C62] Returns the own MODEL KEY (src/view/assets/mechModelKey.js): that type + the own parts by the same rule as every
   * other mech (MechsView.modelKeyFor: loadout parts of the match balance, else arms per weapon type); requested from the
   * library once (lazy V2 loading), then waited for.
   */
  #ownType() {
    const lib = this.modelLibrary;
    if (!this.ownArmsKey) {
      if (!lib.catalogReady) { lib.loadCatalog(); return null; }   // shared job: cheap while it loads
      this.#setOwnKey((this.cockpitFaction && lib.typeIdForRace(this.cockpitFaction)) || COCKPIT_ARMS.anim.fallbackType);
    }
    // [C58 QA] the GLB may still be on its way (network: render runs during the boot; 2nd match: new ModelLibrary,
    // shared animation library) - wait for it, else the grey arms would stay for good
    const k = this.ownArmsKey;
    return lib.hasMech(k) || lib.failed.has(this.ownArmsFailKey) ? k : null;
  }

  /**
   * [C67] The own mech came back in another loadout (team deathmatch respawn, QA C67): the own arms are rebuilt for its
   * weapons and parts - grey placeholders at once, AnimArms again once that model key is loaded (#ensureAnimArms). The
   * key comes from MechsView.keyForDef (balance model / parts of the loadout; Arena set them with setLoadoutModels), the
   * type falling back to the current own type. Rare (a respawn); allocates.
   * [C126 round 3] A new model key not loaded yet: requested, the current arms stay and false is returned (the caller asks
   * again next frame) - no grey arms in between (a Steelfront purchase swaps the arms in the running match). true = rebuilt.
   * @returns {boolean}
   */
  refreshOwnLoadout() {
    const p = this.sim.player;
    if (this.modelLibrary && this.ownArmsKey) {
      this.ownStartKey ??= this.ownArmsKey;   // choice 0 = the start loadout: its key as the boot found it
      const key = this.mechs.ownKeyForChoice(this.sim.playerIndex, p.def) ?? this.ownStartKey;
      if (key !== this.ownArmsKey) {
        const lib = this.modelLibrary;
        if (!lib.hasMech(key) && !lib.failed.has(`mech:${key}`)) { lib.requestMech(key); return false; }   // [C126 round 3]
        this.ownArmsKey = key;
        this.ownArmsFailKey = `mech:${key}`;
        this.modelLibrary.requestMech(key);
      }
    }
    this.arms.dispose();
    this.arms = new ArmsView({ camera: this.camera, cfg: COCKPIT_ARMS, shapes: COCKPIT_WEAPONS, effectScale: this.effectScale,
      rng: this.rng, teamColor: this.ownTeamColor });
    this.arms.setLoadout(mountTypes(p, _types));
    if (this.armsConsoleTop !== null) this.arms.setConsoleTop?.(this.armsConsoleTop);
    this.animArmsDone = false;
    return true;
  }

  /** [C62] Own model key of a model type (allocates: once) and its request */
  #setOwnKey(type) {
    this.ownArmsKey = this.mechs.modelKeyFor(this.sim.playerIndex, type) ?? type;
    this.ownArmsFailKey = `mech:${this.ownArmsKey}`;
    this.modelLibrary.requestMech(this.ownArmsKey);
  }

  /**
   * [C58] Swaps the grey fallback arms for AnimArms once the own mech type and the animation library are loaded (checked
   * each frame until then; a failed type / creation keeps the fallback for good, a warning in the console)
   */
  #ensureAnimArms() {
    if (this.animArmsDone || !this.modelLibrary) return;
    const animLib = getAnimLibrary();
    if (!animLib) return;
    const type = this.#ownType();
    if (!type) return;
    this.animArmsDone = true;
    if (!this.modelLibrary.hasMech(type)) { console.warn(`[crew] own arms: mech type ${type} not loaded, grey arms kept`); return; }
    let anim = null;
    try {
      anim = new AnimArms({ camera: this.camera, cfg: COCKPIT_ARMS, shapes: COCKPIT_WEAPONS, effectScale: this.effectScale,
        rng: this.rng, sim: this.sim, library: this.modelLibrary, typeId: type, teamColor: this.ownTeamColor, animLib,
        modelParts: this.cfg.mechView?.modelParts, types: mountTypes(this.sim.player, _types) });
      anim.setConsoleTop(this.armsConsoleTop);
    } catch (err) {
      console.warn('[crew] own arms: animated arms failed, grey arms kept', err);
      anim?.dispose();
      return;
    }
    this.arms.dispose();
    this.arms = anim;
  }

  /** [C10] viewport shutter of the cockpit frame: 0 = open .. 1 = closed (hook for the C9 start sequence) */
  setShutter(k) { this.frame.setShutter(k); }

  /** [C10] cockpit power 0..1: cabin lights + instrument screen brightness (hook for the C9 start sequence) */
  setCockpitPower(k) {
    this.frame.setLights(k);
    this.console.setScreenPower(k);
  }

  /** Draws the current state again without advancing anything (paused, resized) */
  draw() {
    const r = this.renderer;
    this.effects.weaponFx.compile(r, this.camera);   // [C88 review D5] once after the effect models loaded
    this.mechs.compileHidden(r, this.camera);        // [C95 QA] mechs / vehicles spawned later: no stall at the spawn
    this.vehicles?.compile(r, this.camera);
    this.aircraft?.compile(r, this.camera);   // [C97]
    r.autoClear = false;
    r.clear();
    // [C39] a fully closed shutter in the own cockpit: no map behind it (only the cockpit on the dark veil)
    const veil = this.frame.shutter >= 1 && this.#frameShown();   // [C79] flyover, [C92] cutscene, [C94] on foot: the world
    if (veil) {   // [C64] no curve behind a closed shutter
      this.#veilWorld();
      r.render(this.scene, this.camera);
      this.#unveilWorld();
    } else if (this.#lensOn()) {
      this.#drawCurvedWorld();
    } else {
      r.render(this.scene, this.camera);
    }
    // [C144 round 2] own cockpit overlay (cloak veil, edge flash of a shield hit outside the view): its own pass, not in
    // the rear view, flat over the lens picture; not behind a closed shutter
    if (!veil && this.#frameShown()) this.shields.drawOverlay(r);
    // [C65] rear view: its pass (every N-th rendered frame; none on a paused redraw) and its picture, after the world
    // (+ frame), before the arms / console; render target null here. Not shown: spectator, overview, shutter not fully open,
    // own mech destroyed (the frame hides; becoming active again takes a fresh pass).
    // [C65 QA] only with the shutter fully open (like the arms): the HUD with the frame is hidden while it moves
    if (this.rear) this.rear.draw(this.frame.shutter <= 0 && this.#frameShown() && (this.sim.player.alive || this.sim.player.arriving > 0));   // [C67] riding up, [C94] not on foot
    if (!this.#frameShown()) return;   // [C20] spectator ([C25] overview, [C79] flyover, [C92] cutscene, [C94] on foot): the world only
    // the arms over the world (never cut by walls); hidden behind a closing viewport shutter. [C17] Own camera: same
    // pose / fov, near plane close to the eye (the forearm comes ~0.14 m in front of it)
    // [C72] the opaque helmet covers them: its stencil mask (world camera, exactly where the frame was drawn) before the
    // arms pass, which is drawn with the stencil test locked to "not in the mask"; walls still never cut them
    if (this.frame.shutter <= 0) {
      r.clearDepth();
      const masked = this.armsUnderHelmet && this.#drawHelmetMask();
      const st = r.state.buffers.stencil;
      if (masked) {
        st.setTest(true);
        st.setFunc(THREE.NotEqualStencilFunc, this.armsMaskBit, this.armsMaskBit);
        st.setOp(THREE.KeepStencilOp, THREE.KeepStencilOp, THREE.KeepStencilOp);
        st.setLocked(true);   // the arms' own materials (stencilWrite false) would switch the test off
      }
      r.render(this.arms.scene, this.arms.eyeCamera);
      if (masked) {
        st.setLocked(false);
        st.setTest(false);
      }
    }
    if (!this.console.visible) return;   // [C32] HUD levels light / clear: no mask console
    r.clearDepth();
    r.render(this.console.scene, this.console.camera);
  }

  /**
   * [C64] The world without the cockpit frame into the lens target, the curved picture to the screen, then the frame
   * straight over it (#drawFrameFlat). The frame's visibility (spectator / overview hide it) is kept.
   */
  #drawCurvedWorld() {
    const frame = this.frame.group;
    const frameShown = frame.visible;
    frame.visible = false;
    this.lens.begin(this.camera);   // [C103] the camera draws the world with the wider overscan projection
    try {
      this.renderer.render(this.scene, this.camera);
    } finally {   // [C103 review] a throw mid-pass must not leave the wide projection / hidden frame / bound target behind
      frame.visible = frameShown;
      this.lens.end();   // [C103] the camera's own projection back before the frame / arms / HUD
    }
    if (frameShown) this.#drawFrameFlat();
  }

  /**
   * [C64] Only the camera's children (the frame) with the scene's lights and fog, over the curved world: the world is
   * hidden like behind the veil (#veilWorld, no background = no clear), the shadow maps and the scene's matrices of the
   * world pass are reused (no second update).
   */
  #drawFrameFlat() {
    const r = this.renderer;
    const scene = this.scene;
    r.clearDepth();
    this.#veilWorld(null);
    const autoMatrix = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    r.render(scene, this.camera);
    scene.matrixWorldAutoUpdate = autoMatrix;
    this.#unveilWorld();
  }

  /**
   * [C72] Stencil mask (bit armsMaskBit, the stencil cleared first) of the opaque cockpit frame / helmet - the camera's
   * children: every faction's helmet, frame.glb, the placeholders, whatever the HUD level shows - seen by the world camera,
   * so the mask is exactly the frame drawn on the screen (straight, also over the C64-curved world). Not depth: the helmet
   * sits ~1.2 m from the eye, the mech-sized arms come closer (~1 m). Like #drawFrameFlat: the world veiled (no background
   * = no clear, no shadow update), the world pass's matrices reused; one override material, the frame's see-through parts
   * (CockpitFrame.setOccluderPass) hidden meanwhile. Costs one draw call per shown frame mesh (the helmet batch: one per
   * material, plus dial / ear segment meshes). false = no mask (the frame is hidden: own mech destroyed).
   */
  #drawHelmetMask() {
    const frame = this.frame;
    if (!frame.group.visible) return false;
    const r = this.renderer;
    const scene = this.scene;
    // every bit (three 0.160 clear() sets the write mask to all bits itself): the C68 bunker bits are done after the world pass
    r.clearStencil();
    this.#veilWorld(null);
    const autoMatrix = scene.matrixWorldAutoUpdate;
    const override = scene.overrideMaterial;
    scene.matrixWorldAutoUpdate = false;
    scene.overrideMaterial = this.helmetMaskMat;
    frame.setOccluderPass(true);
    r.render(scene, this.camera);
    frame.setOccluderPass(false);
    scene.overrideMaterial = override;
    scene.matrixWorldAutoUpdate = autoMatrix;
    this.#unveilWorld();
    return true;
  }

  dispose() {
    this.helmetMaskMat.dispose();   // [C72]
    this.lens.dispose();   // [C64]
    this.rear = syncRearView(this.rear, false);   // [C65] target, quad, DOM frame, graphics listener
    this.disposed = true;   // a map-object load finishing later builds nothing
    this.mapBuilt?.dispose();
    this.mapBuilt = null;
    this.bunkerView?.dispose();   // [C68] before the map (gives the terrain materials their stencil back)
    this.bunkerView = null;
    this.mapWorld?.dispose();   // [C28] also gives the renderer its shadow settings back
    this.mapWorld = null;
    this.water?.dispose();      // [C106]
    this.water = null;
    this.targets.dispose();
    this.mechs.dispose();
    this.monsters?.dispose();      // [C25] before the effects they feed
    this.leapMarkers?.dispose();   // [C107]
    this.leapMarkers = null;
    this.defenseScene?.dispose();
    this.mapMarkers?.dispose();    // [C79]
    this.mapMarkers = null;
    this.mission?.dispose();       // [C92]
    this.dust?.dispose();          // [C99]
    this.dust = null;
    this.mission = null;
    this.vehicles?.dispose();      // [C95] before the effects it feeds
    this.vehicles = null;
    this.aircraft?.dispose();      // [C97]
    this.aircraft = null;
    this.structures?.dispose();    // [C76]
    this.steelfront?.dispose();    // [C123]
    this.steelfront = null;
    this.crystals?.dispose();
    this.buildPreview?.dispose();
    this.structures = null;
    this.crystals = null;
    this.buildPreview = null;
    this.monsters = null;
    this.defenseScene = null;
    this.shields.dispose();   // [C144] before the effects it feeds
    this.effects.dispose();
    this.frame.dispose();
    this.console.dispose();
    this.arms.dispose();
    this.groundGeo.dispose();
    this.groundMat.dispose();
    this.grid.geometry.dispose();
    this.grid.material.dispose();
    this.boxes.dispose();
    this.boxGeo.dispose();
    this.boxMat.dispose();
    this.scene.clear();
    this.renderer.autoClear = this.savedAutoClear;
  }
}
