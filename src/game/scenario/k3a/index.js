// Steel Men – [K3a] campaign AI modes of the simulation: registrations (docs/notes/k3a-forces.md).
// main.js imports this module once, before the first validateMission (conditions must be registered by then).
// Without a running scenario nothing here touches the simulation (Combat hooks are installed by a Scenario only).
import { registerScenarioExtension } from '../Scenario.js';
import { K3aState } from './K3aState.js';
import './conditions.js';

registerScenarioExtension('k3a', (sc) => new K3aState(sc));
