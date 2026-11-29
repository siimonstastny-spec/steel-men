// Steel Men – [K10] Mars campaign texts (en): aggregates the part files campaign.mars.<part>.en.js (one owner per part).
import g1 from './campaign.mars.g1.en.js';
import g2 from './campaign.mars.g2.en.js';
import g3 from './campaign.mars.g3.en.js';
import g4 from './campaign.mars.g4.en.js';
import g5 from './campaign.mars.g5.en.js';
import g6 from './campaign.mars.g6.en.js';
import mech from './campaign.mars.mech.en.js';

export default { ...g1, ...g2, ...g3, ...g4, ...g5, ...g6, ...mech };
