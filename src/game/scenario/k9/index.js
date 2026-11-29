// Steel Men - [K9] Earth campaign mechanics (DETECT etc.). Importing this file registers its conditions / actions / scripts
// (main.js imports it before validateMission, like k3a/k3b/k5). Idempotent.
import './detect.js';          // [W1] condition `detected` (DETECT), extension `k9detect`
import './autopilotRoute.js';  // [W1] test driver script `autopilot:route` (squad / stealth / escape missions)
import './routeChoice.js';     // [W4] action `routeChoice`, condition `routeClear` (Z8 escort route), test driver `autopilot:phases`
