// Steel Men – [K8] Venus campaign mechanics: registrations (docs/notes/k8-w1.md, k8-interfaces.md).
// main.js imports this module once, before the first validateMission (action `shield`, condition `shieldUp`) and before
// new Scenario (extension `k8`). The scripts `artillerySalvo` and `floodBridge` are registered by scripts/index.js.
import './shield.js'; // extension `k8` (mission key `shields`), action `shield`, condition `shieldUp`, event `shield`
