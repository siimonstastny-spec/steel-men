// STEEL MEN: Crew - bot call signs (block C67, PLAN kap. 1 2026-12-11: "boti budou mít nějaké random jména ... z RTS, na konci
// suffix s mezerou [bot]"). Pure and deterministic: the same round seed and mech list give the same names on every peer
// (host, clients, single player), no repeat within a round while names last. Data: data/botNames.json (copy of the RTS
// AI_PLAYERS.names). Display "Name [bot]" through i18n bot.nameFormat (the caller formats).
//
//   const list = await loadBotNames();                       // string[] (cached; [] when the file is missing)
//   const names = pickBotNames(list, seed, bots);            // names[i] = call sign of mech i ('' = not a bot)
import { Rng, seedFrom } from '../sim/Rng.js';

/** Mixed into the round seed so the names do not follow the simulation's own first rolls */
const BOT_SEED_SALT = 0x5bd1e995;

export const BOT_NAMES_URL = new URL('../../data/botNames.json', import.meta.url).href;

let cache = null;

/** The call sign list of data/botNames.json (loaded once; [] on failure: callers fall back to numbered bots) */
export function loadBotNames() {
  cache ??= fetch(BOT_NAMES_URL).then((r) => (r.ok ? r.json() : null)).then((d) => cleanNames(d?.names)).catch(() => []);
  return cache;
}

/** Only non-empty strings, no duplicates */
function cleanNames(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const n of list) if (typeof n === 'string' && n.trim() && !out.includes(n.trim())) out.push(n.trim());
  return out;
}

/**
 * Call signs of the bots of one round: bots[i] = mech i is a bot. A seeded shuffle of the list (own Rng, the round seed),
 * dealt in mech order; past the list's length the names repeat with a number ("Anvil 2"). Not a bot: ''.
 */
export function pickBotNames(list, seed, bots) {
  const names = cleanNames(list);
  const out = bots.map(() => '');
  if (names.length === 0) return out;
  // seedFrom first: a host's string seed and a client's numeric round seed (protocol roundSeed = seedFrom(seed)) agree
  const rng = new Rng((seedFrom(seed) ^ BOT_SEED_SALT) >>> 0);
  const order = names.slice();
  for (let i = order.length - 1; i > 0; i--) {   // Fisher-Yates with the round's own generator
    const j = rng.int(i + 1);
    const t = order[i]; order[i] = order[j]; order[j] = t;
  }
  let k = 0;
  for (let i = 0; i < bots.length; i++) {
    if (!bots[i]) continue;
    const lap = Math.floor(k / order.length);
    out[i] = lap === 0 ? order[k % order.length] : `${order[k % order.length]} ${lap + 1}`;
    k++;
  }
  return out;
}
