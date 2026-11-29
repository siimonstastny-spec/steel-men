// Steel Men – [K6] Mercury M5–M13: registrations of small engine additions (conditions / actions / scripts) per worker.
// main.js (prepareCampaign) imports this module once, before validateMission and new Scenario (same as k3a / k3b / k5).
// Each worker owns its own folder; a worker's index.js imports its modules (empty = nothing added).
import './w1/index.js'; // [K6-W1] M05, M08, M09
import './w2/index.js'; // [K6-W2] M06, M07, M12
import './w3/index.js'; // [K6-W3] M10, M11
import './w4/index.js'; // [K6-W4] M13
