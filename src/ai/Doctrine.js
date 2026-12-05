// Steel Men AI – [AID1] doctrine choice of an AI seat (docs/roadmap/ai-doctrines.md). Pure functions, importable by
// the UI, the lobby, saves and main.js without loading the AI data (only config).
//   choice   = what the seat chose: a doctrine id (AID1.doctrines) or AID1.random; stored in the lobby seat (`doctrine`),
//              New game settings and saves (settings.aiDoctrine[team]) – the random choice stays secret in lobbies
//   resolved = concrete doctrine id; resolveDoctrine(choice, seed, team) is the same on every machine and after every
//              reload / save restore / continue lobby (pure hash of the match seed and the team – no world.rng / ai.rng,
//              so drawing it never moves the simulation or the AI generators)
//   unknown / missing value (older saves, older clients, campaign, debug harnesses) = AID1.fallback (today's AI)
import { AID1 } from '../config.js';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
/** Salt of the random doctrine draw (keeps it apart from other seed-derived values) */
const RANDOM_SALT = 0x41494431; // 'AID1'

/** Is `id` a concrete doctrine id? */
export const isDoctrine = (id) => AID1.doctrines.includes(id);

/** Valid seat choice (doctrine id or random); anything else → fallback. Use for network / save / UI input. */
export function normalizeDoctrineChoice(value) {
  return value === AID1.random || isDoctrine(value) ? value : AID1.fallback;
}

/** Hash of the match seed and the team (FNV-1a over 32-bit words) */
function seedHash(seed, team) {
  let h = FNV_OFFSET;
  for (const v of [RANDOM_SALT, Number(seed) >>> 0, Math.floor(Number(seed) / 0x100000000) >>> 0, team >>> 0]) {
    for (let s = 0; s < 32; s += 8) h = Math.imul(h ^ ((v >>> s) & 0xff), FNV_PRIME);
  }
  return h >>> 0;
}

/**
 * Concrete doctrine of a seat: a doctrine id stays; random → drawn from the match seed and the team; unknown → fallback.
 * @param {string|null|undefined} choice
 * @param {number} seed  match seed (settings.seed / world seed)
 * @param {number} team
 */
export function resolveDoctrine(choice, seed, team) {
  if (isDoctrine(choice)) return choice;
  if (choice !== AID1.random) return AID1.fallback;
  return AID1.doctrines[seedHash(seed, team) % AID1.doctrines.length];
}

/** i18n key of the story name of a doctrine for a race (stats.json race key) */
export const doctrineNameKey = (id, race) => `ai.doctrine.${id}.${race}`;
/** i18n key of the generic style (Balanced / Defender / Vehicle commander) – fallback without a race */
export const doctrineStyleKey = (id) => `ai.doctrine.${id}.style`;
/** i18n key of the style bubble of a choice (doctrine id or random) */
export const doctrineHintKey = (choice) => (choice === AID1.random ? 'ai.doctrine.random.hint' : `ai.doctrine.${choice}.hint`);
/** i18n key of the label of a choice in a lobby / New game select (random → 'ai.doctrine.random') */
export const doctrineChoiceKey = (choice, race) => (choice === AID1.random ? 'ai.doctrine.random' : doctrineNameKey(choice, race));
