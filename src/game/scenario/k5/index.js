// Steel Men – [K5] campaign II mechanics (SUN, FRONT, STORM, CINE, LAUNCH): registrations (docs/notes/k5-interfaces.md).
// main.js imports this module once, before the first validateMission (action / condition `mechanic`, `cinematic`, script
// `shipLaunch` must be registered by then) and before new Scenario (extension `k5`).
import './Mechanics.js';           // extension `k5`, action + condition `mechanic`
import './sun.js';                 // mechanic `sun`
import './front.js';               // mechanic `front`
import './storm.js';               // mechanic `storm`
import './cinematic.js';           // [W3] action `cinematic`, condition `cinematicIdle`, extension `k5cine`
import '../scripts/shipLaunch.js'; // [W3] script `shipLaunch`
