// Steel Men – [K10] Mars campaign texts (cs): aggregates the part files campaign.mars.<part>.cs.js (one owner per part).
import g1 from './campaign.mars.g1.cs.js';
import g2 from './campaign.mars.g2.cs.js';
import g3 from './campaign.mars.g3.cs.js';
import g4 from './campaign.mars.g4.cs.js';
import g5 from './campaign.mars.g5.cs.js';
import g6 from './campaign.mars.g6.cs.js';
import mech from './campaign.mars.mech.cs.js';

export default { ...g1, ...g2, ...g3, ...g4, ...g5, ...g6, ...mech };
