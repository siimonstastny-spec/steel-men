// Steel Men – K3b campaign mechanics (NAV, CHAIN, GATE, ESCORT, DEFECT, captured).
// Importing this module registers the K3b conditions, actions and scripts in the scenario registry.
// Must be imported before validateMission (main.js imports it once at the top).
// nav.js and chain.js are imported by Entities.js itself.
import './gate.js';                 // action `gate`, condition `gateOpen`
import './convoy.js';               // action `convoy`, condition `arrived`, script `k3b:convoy`
import './captured.js';             // condition `captured`
import '../scripts/defectHalf.js';  // script `defectHalf` (not via scripts/index.js – circular import)
