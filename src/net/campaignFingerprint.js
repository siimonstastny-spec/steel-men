// Steel Men – data fingerprint of the co-op campaign [K7-net] (docs/notes/k7-net.md, docs/blocks/K7-rozhodnuti.md §4).
// Two co-op players must run the same campaign / mission data, else the lockstep desyncs. The co-op lobby compares this
// string next to SIM_VERSION (presence field `fp`, state.dataFp): a peer with another fingerprint is never seated
// (lobby.error.dataVersion).
//   await computeCampaignFingerprint() → string (hex), cached for the page
// Input, in a fixed order: data/campaign/<id>.json of SCENARIO.campaigns + SCENARIO.debugCampaigns (both always, so the
// ?testCampaign=1 flag does not change the result), the shared files (profiles, characters, loadouts, entities), every
// mission file the campaigns list (campaign order, then mission order, duplicates once), and the save fingerprint
// (stats.json + map) of every mission map (SaveStore.currentFingerprint). A missing file counts as a fixed token.
import { SCENARIO } from '../config.js';
import { currentFingerprint } from '../core/SaveStore.js';

const SHARED_FILES = ['profiles', 'characters', 'loadouts', 'entities'];
const MISSING = '\u0000missing';
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const DJB_SEED = 5381;
const DJB_MUL = 33;
const HEX = 16;
const HEX_WORD = 8;

let cached = null;

/** Raw text of a data file, MISSING when it cannot be read */
async function fetchText(url) {
  try {
    const res = await fetch(url);
    return res.ok ? await res.text() : MISSING;
  } catch {
    return MISSING;
  }
}

/** Two independent 32-bit string hashes (FNV-1a + djb2), fed incrementally */
class TextHash {
  constructor() { this.a = FNV_OFFSET; this.b = DJB_SEED; }
  add(text) {
    const s = String(text);
    let a = this.a;
    let b = this.b;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, FNV_PRIME);
      b = (Math.imul(b, DJB_MUL) + c) | 0;
    }
    this.a = a;
    this.b = b;
    return this;
  }
  /** name + length + text: file boundaries can never shift into each other */
  addFile(name, text) { return this.add(`\u0001${name}\u0002${text.length}\u0003`).add(text); }
  hex() { return (this.a >>> 0).toString(HEX).padStart(HEX_WORD, '0') + (this.b >>> 0).toString(HEX).padStart(HEX_WORD, '0'); }
}

const missionFile = (m) => String(m?.file ?? m?.id ?? '').trim();

async function compute() {
  const h = new TextHash();
  const campaignIds = [...new Set([...(SCENARIO.campaigns ?? []), ...(SCENARIO.debugCampaigns ?? [])])];
  const campaignTexts = await Promise.all(campaignIds.map((id) => fetchText(`${SCENARIO.campaignsUrl}${id}.json`)));
  const sharedTexts = await Promise.all(SHARED_FILES.map((n) => fetchText(`${SCENARIO.campaignsUrl}${n}.json`)));
  const files = [];
  campaignIds.forEach((id, i) => {
    h.addFile(`campaign/${id}`, campaignTexts[i]);
    if (campaignTexts[i] === MISSING) return;
    let json = null;
    try { json = JSON.parse(campaignTexts[i]); } catch { return; } // the text above already carries the broken file
    for (const m of Array.isArray(json?.missions) ? json.missions : []) {
      const f = missionFile(m);
      if (f && !files.includes(f)) files.push(f);
    }
  });
  SHARED_FILES.forEach((n, i) => h.addFile(`shared/${n}`, sharedTexts[i]));
  const missionTexts = await Promise.all(files.map((f) => fetchText(`${SCENARIO.missionsUrl}${f}.json`)));
  const maps = [];
  files.forEach((f, i) => {
    h.addFile(`mission/${f}`, missionTexts[i]);
    if (missionTexts[i] === MISSING) return;
    try {
      const map = JSON.parse(missionTexts[i])?.map;
      if (typeof map === 'string' && map && !maps.includes(map)) maps.push(map);
    } catch { /* broken mission: its text is hashed */ }
  });
  // stats.json + the mission maps (same fingerprint the saves use)
  for (const map of maps) {
    let fp = MISSING;
    try { fp = String(await currentFingerprint(map)); } catch { /* unknown map: fixed token */ }
    h.addFile(`map/${map}`, fp);
  }
  return h.hex();
}

/** Fingerprint of the co-op data of this page (computed once; a failed run is retried on the next call) */
export function computeCampaignFingerprint() {
  cached ??= compute().catch((err) => { cached = null; throw err; });
  return cached;
}
