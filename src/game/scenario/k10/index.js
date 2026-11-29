// Steel Men – [K10] Mars mechanics (GROW, clanJoins, VORTEX, COUNT): registrations.
// main.js prepareCampaign imports this module once, before the first validateMission and before new Scenario.
// Imports are added by the K10 coordinator when a mechanic is finished.
import './grow.js';               // [W1] extension `k10grow`, script + action `growCamp`, condition `campStage`
import '../scripts/clanJoins.js'; // [W1] script `clanJoins`
import './vortex.js';             // [W2] mechanic `vortex` (k5/Mechanics.js registry), extension `k10vortex`
import './count.js';              // [W2] COUNT `chargeCountdown`, extension `k10count`
