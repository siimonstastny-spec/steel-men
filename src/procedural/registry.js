// Steel Men – registry of procedural building models (roadmap 18). Structure.js and the preview ask here whether a
// structure id has a procedural model and create it. A new building registers with one line in
// PROCEDURAL_STRUCTURES (id = stats.json → structures key). Visual only.
import { PROC_BUILDINGS } from '../config.js';
import { getStats } from '../data/Stats.js';
import { VehicleFactoryProc } from './VehicleFactoryProc.js';
import { MatterConverterProc } from './MatterConverterProc.js';
import { ResearchFacilityProc } from './ResearchFacilityProc.js';
import { SolarPanelProc } from './SolarPanelProc.js';
import { RobotPartFactoryProc } from './RobotPartFactoryProc.js';
import { RobotAssemblyBayProc } from './RobotAssemblyBayProc.js';
import { CryoFarmProc } from './CryoFarmProc.js';
import { CrewTrainingFacilityProc } from './CrewTrainingFacilityProc.js';
import { AircraftHangarProc } from './AircraftHangarProc.js';
import { EnergyBankProc } from './EnergyBankProc.js';
import { AdvancedResearchFacilityProc } from './AdvancedResearchFacilityProc.js';
import { PointDefenseProc } from './PointDefenseProc.js';
import { AaTurretProc } from './AaTurretProc.js';
import { RailGunProc } from './RailGunProc.js';
import { OutpostProc } from './OutpostProc.js';
import { ReconTowerProc } from './ReconTowerProc.js';
import { PowerGeneratorProc } from './PowerGeneratorProc.js';
import { OreDeepExtractorProc } from './OreDeepExtractorProc.js';
import { MobileWallProc } from './MobileWallProc.js';
import { WallSegmentProc } from './WallSegmentProc.js';
import { MobileWallGunTurretProc, MobileWallLaserTurretProc } from './WallTurretProc.js';
import { WallGateProc } from './WallGateProc.js';
import { CrewQuartersProc } from './CrewQuartersProc.js';
// [B3] research T2/T3 buildings
import { OrbitalBombProc } from './OrbitalBombProc.js';
import { TectonicTorpedoProc } from './TectonicTorpedoProc.js';
import { PhaseChargeProc } from './PhaseChargeProc.js';
import { ImagingPoleProc } from './ImagingPoleProc.js';

/** [OL3] procedural model variants of one structure id, chosen per faction by stats.json structures.<id>.byRace.<race>.procModel
 * (default = the structure id in PROCEDURAL_STRUCTURES) */
const PROCEDURAL_VARIANTS = {
  quartersCrewTower: (race, teamColor) => new CrewQuartersProc({ race, teamColor }),
};

export { loadBuildingStyles } from './BuildingStyle.js';

/** structure id → (race, teamColor) => ProcModel */
const PROCEDURAL_STRUCTURES = {
  factoryVehicle: (race, teamColor) => new VehicleFactoryProc({ race, teamColor }),
  centerCommand: (race, teamColor) => new MatterConverterProc({ race, teamColor }),
  centerResearch: (race, teamColor) => new ResearchFacilityProc({ race, teamColor }),
  panelSolar: (race, teamColor) => new SolarPanelProc({ race, teamColor }),
  factoryRobot: (race, teamColor) => new RobotPartFactoryProc({ race, teamColor }),
  bayRobot: (race, teamColor) => new RobotAssemblyBayProc({ race, teamColor }),
  quartersCrew: (race, teamColor) => new CryoFarmProc({ race, teamColor }),
  centerTraining: (race, teamColor) => new CrewTrainingFacilityProc({ race, teamColor }),
  hangarAircraft: (race, teamColor) => new AircraftHangarProc({ race, teamColor }),
  bankEnergy: (race, teamColor) => new EnergyBankProc({ race, teamColor }),
  centerResearchAdvanced: (race, teamColor) => new AdvancedResearchFacilityProc({ race, teamColor }),
  turretAntiLand: (race, teamColor) => new PointDefenseProc({ race, teamColor }),
  turretAntiAir: (race, teamColor) => new AaTurretProc({ race, teamColor }),
  turretRail: (race, teamColor) => new RailGunProc({ race, teamColor }),
  outpost: (race, teamColor) => new OutpostProc({ race, teamColor }),
  towerRecon: (race, teamColor) => new ReconTowerProc({ race, teamColor }),
  generatorPower: (race, teamColor) => new PowerGeneratorProc({ race, teamColor }),
  extractorOreDeep: (race, teamColor) => new OreDeepExtractorProc({ race, teamColor }),
  wall: (race, teamColor) => new MobileWallProc({ race, teamColor }),
  wallSegment: (race, teamColor) => new WallSegmentProc({ race, teamColor }),
  turretWallGun: (race, teamColor) => new MobileWallGunTurretProc({ race, teamColor }),
  turretWallLaser: (race, teamColor) => new MobileWallLaserTurretProc({ race, teamColor }),
  wallGate: (race, teamColor) => new WallGateProc({ race, teamColor }),
  bombIon: (race, teamColor) => new OrbitalBombProc({ race, teamColor }),
  bombNuclear: (race, teamColor) => new TectonicTorpedoProc({ race, teamColor }),
  bombPlasma: (race, teamColor) => new PhaseChargeProc({ race, teamColor }),
  bombFusion: (race, teamColor) => new OrbitalBombProc({ race, teamColor }), // [SW1] fallback of BombFusionMercury.glb
  towerLookout: (race, teamColor) => new ImagingPoleProc({ race, teamColor }),
};

/** Structure ids that have a procedural model */
export const proceduralIds = () => Object.keys(PROCEDURAL_STRUCTURES);

/** Has this structure id a procedural model? */
export const hasProceduralModel = (id) => Object.hasOwn(PROCEDURAL_STRUCTURES, id);

/** Procedural models switched on: PROC_BUILDINGS.enabled, and `window.steelMen.procedural = false` turns them off (comparison) */
export const proceduralEnabled = () => PROC_BUILDINGS.enabled && globalThis.window?.steelMen?.procedural !== false;

/** Should this structure use its procedural model now? */
export const useProceduralModel = (id) => proceduralEnabled() && hasProceduralModel(id);

/** Procedural variant of a structure for a faction (stats.json structures.<id>.byRace.<race>.procModel), null = default */
function variantOf(id, race) {
  try { return getStats().structures?.[id]?.byRace?.[race]?.procModel ?? null; } catch { return null; } // stats not loaded yet: default
}

/** New procedural model for a structure id, or null when there is none (needs loadBuildingStyles() done) */
export function createProceduralStructure(id, race, teamColor) {
  const create = PROCEDURAL_VARIANTS[variantOf(id, race)] ?? PROCEDURAL_STRUCTURES[id];
  return create ? create(race, teamColor) : null;
}
