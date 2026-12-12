// STEEL MEN: Crew - cutscene data (block C93): data/campaign/cutscenes/<id>.json checked and the camera path baked. Pure apart
// from loadCutscene (fetch). Format (version 1, see docs/notes/c93-campaign-story-ui.md):
//   { version, id, arena?, units?: 'm' | 'arena', fov?, fadeIn?, fadeOut?, title?, sub?,
//     keys: [{ t, pos: [x, y, z], look: [x, y, z], fov? }],          // t in seconds, the first 0, rising; the last = the length
//     subtitles: [{ at, speaker, key, duration? }] }                 // radio messages at a time (speaker = character id | 'merc')
// units 'arena': x / z of pos and look are shares of the arena half size (-1..1), y stays metres; the arena of the scene context
// gives the size (sceneContext.arena.size) - the same data fits a map that grows. 'm' = metres.
//
//   cleanCutscene(raw) -> { cutscene | null, problems: [text] }   (never throws)
//   bakeCutscene(cutscene, { half, samplesPerSecond }) -> route { n, seconds, pos, look, fov } (Float32Array; the pos / look part
//       has the shape of IntroFlyover's baked route, so sampleIntroRoute samples it)
//   sampleCutscene(route, t, out) -> out { px, py, pz, lx, ly, lz, fov } (allocation free)
//   loadCutscene(id) -> Promise<{ cutscene, problems }>
import { CAMPAIGN_CUTSCENE } from '../../config/campaignUi.js';
import { CAMPAIGN_ROOT_URL } from '../../config/campaign.js';
import { sampleIntroRoute } from '../IntroFlyover.js';
import { validSpeaker } from './speakers.js';

const C = CAMPAIGN_CUTSCENE;
const L = C.limits;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const vec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((x) => num(x) && Math.abs(x) <= L.maxCoord);
const I18N_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.]{0,127}$/;
const validKey = (k) => typeof k === 'string' && I18N_KEY_RE.test(k);

/** A valid cutscene id (file name) */
export const validCutsceneId = (id) => typeof id === 'string' && C.idPattern.test(id);

/** Cleaned cutscene or null + the problems (a cutscene with a problem in its keys is refused whole; a bad subtitle is dropped) */
export function cleanCutscene(raw) {
  const problems = [];
  if (!isObject(raw)) return { cutscene: null, problems: ['cutscene: not an object'] };
  if (raw.version !== undefined && raw.version !== C.version) problems.push(`cutscene: version ${raw.version} (reads ${C.version})`);
  if (!validCutsceneId(raw.id)) return { cutscene: null, problems: [...problems, 'cutscene: bad id'] };
  const id = raw.id;
  const units = raw.units === undefined ? C.defaults.units : raw.units;
  if (!C.units.includes(units)) return { cutscene: null, problems: [...problems, `${id}: bad units "${units}"`] };
  const fovOk = (f) => num(f) && f >= L.minFov && f <= L.maxFov;
  const fov = raw.fov === undefined ? C.defaults.fov : raw.fov;
  if (!fovOk(fov)) return { cutscene: null, problems: [...problems, `${id}: bad fov`] };

  const keysRaw = Array.isArray(raw.keys) ? raw.keys : [];
  if (keysRaw.length < L.minKeys || keysRaw.length > L.maxKeys) return { cutscene: null, problems: [...problems, `${id}: needs ${L.minKeys}..${L.maxKeys} keys`] };
  const keys = [];
  for (let i = 0; i < keysRaw.length; i++) {
    const k = keysRaw[i];
    if (!isObject(k) || !num(k.t) || !vec3(k.pos) || !vec3(k.look)) return { cutscene: null, problems: [...problems, `${id}: key ${i} bad`] };
    if (i === 0 ? k.t !== 0 : k.t <= keys[i - 1].t) return { cutscene: null, problems: [...problems, `${id}: key ${i} time must ${i === 0 ? 'be 0' : 'rise'}`] };
    if (k.fov !== undefined && !fovOk(k.fov)) return { cutscene: null, problems: [...problems, `${id}: key ${i} bad fov`] };
    const same = k.pos[0] === k.look[0] && k.pos[1] === k.look[1] && k.pos[2] === k.look[2];
    if (same) return { cutscene: null, problems: [...problems, `${id}: key ${i} looks at itself`] };
    keys.push({ t: k.t, pos: [...k.pos], look: [...k.look], fov: k.fov ?? fov });
  }
  const seconds = keys[keys.length - 1].t;
  if (seconds > L.maxSeconds) return { cutscene: null, problems: [...problems, `${id}: longer than ${L.maxSeconds} s`] };

  const fade = (v, def, name) => {
    if (v === undefined) return def;
    if (num(v) && v >= 0 && v <= seconds / 2) return v;
    problems.push(`${id}: bad ${name} (default used)`);
    return def;
  };
  const fadeIn = fade(raw.fadeIn, Math.min(C.defaults.fadeIn, seconds / 2), 'fadeIn');
  const fadeOut = fade(raw.fadeOut, Math.min(C.defaults.fadeOut, seconds / 2), 'fadeOut');

  const subtitles = [];
  const subsRaw = Array.isArray(raw.subtitles) ? raw.subtitles : [];
  if (subsRaw.length > L.maxSubtitles) problems.push(`${id}: more than ${L.maxSubtitles} subtitles (rest dropped)`);
  for (let i = 0; i < subsRaw.length && subtitles.length < L.maxSubtitles; i++) {
    const s = subsRaw[i];
    const ok = isObject(s) && num(s.at) && s.at >= 0 && s.at <= seconds && validSpeaker(s.speaker) && validKey(s.key)
      && (s.duration === undefined || (num(s.duration) && s.duration > 0));
    if (!ok) { problems.push(`${id}: subtitle ${i} bad (dropped)`); continue; }
    subtitles.push({ at: s.at, speaker: s.speaker, key: s.key, duration: s.duration ?? null });
  }
  subtitles.sort((a, b) => a.at - b.at);

  const title = validKey(raw.title) ? raw.title : null;
  const sub = validKey(raw.sub) ? raw.sub : null;
  const arena = typeof raw.arena === 'string' && /^[a-z0-9_-]{1,40}$/i.test(raw.arena) ? raw.arena : null;
  return { cutscene: { id, arena, units, fov, fadeIn, fadeOut, title, sub, seconds, keys, subtitles }, problems };
}

/** Hermite value of one axis between keys i and i + 1 (velocities from the neighbours; zero at both ends = ease in / out) */
function hermite(keys, field, axis, i, u, tension) {
  const n = keys.length;
  const k0 = keys[i], k1 = keys[i + 1];
  const h = k1.t - k0.t;
  const p0 = k0[field][axis], p1 = k1[field][axis];
  const vel = (j) => {
    if (j <= 0 || j >= n - 1) return 0;
    const a = keys[j - 1], b = keys[j + 1];
    return (2 * tension * (b[field][axis] - a[field][axis])) / (b.t - a.t);
  };
  const m0 = vel(i) * h, m1 = vel(i + 1) * h;
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1;
}

/**
 * The camera path baked into samples at a fixed rate (time is linear in the sample index).
 * half = arena half size in metres (units 'arena'), samplesPerSecond = by graphics quality (CAMPAIGN_CUTSCENE.samplesPerSecond).
 */
export function bakeCutscene(cs, { half = 1, samplesPerSecond = C.samplesPerSecond.medium, tension = C.tension } = {}) {
  const seconds = cs.seconds;
  const n = Math.max(2, Math.ceil(seconds * samplesPerSecond) + 1);
  const pos = new Float32Array(n * 3), look = new Float32Array(n * 3), fov = new Float32Array(n);
  const scaleXZ = cs.units === 'arena' ? half : 1;
  const keys = cs.keys;
  let seg = 0;
  for (let s = 0; s < n; s++) {
    const t = (s / (n - 1)) * seconds;
    while (seg < keys.length - 2 && t > keys[seg + 1].t) seg++;
    const k0 = keys[seg], k1 = keys[seg + 1];
    const u = Math.min(1, Math.max(0, (t - k0.t) / (k1.t - k0.t)));
    for (let a = 0; a < 3; a++) {
      const sc = a === 1 ? 1 : scaleXZ;
      pos[s * 3 + a] = hermite(keys, 'pos', a, seg, u, tension) * sc;
      look[s * 3 + a] = hermite(keys, 'look', a, seg, u, tension) * sc;
    }
    const e = u * u * (3 - 2 * u);   // fov eases between keys
    fov[s] = k0.fov + (k1.fov - k0.fov) * e;
  }
  return { n, seconds, pos, look, fov, stops: [] };
}

/** Camera at time t into out { px, py, pz, lx, ly, lz, fov } (allocation free) */
export function sampleCutscene(route, t, out) {
  sampleIntroRoute(route, t, out);
  const n = route.n;
  const f = Math.min(1, Math.max(0, route.seconds > 0 ? t / route.seconds : 1)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const u = f - i;
  out.fov = route.fov[i] + (route.fov[i + 1] - route.fov[i]) * u;
  return out;
}

/** Loads and cleans data/campaign/cutscenes/<id>.json; never rejects ({ cutscene: null, problems } on failure) */
export async function loadCutscene(id, { rootUrl = CAMPAIGN_ROOT_URL } = {}) {
  if (!validCutsceneId(id)) return { cutscene: null, problems: [`cutscene: bad id "${id}"`] };
  try {
    const res = await fetch(new URL(`${C.dir}${id}.json`, rootUrl));
    if (!res.ok) return { cutscene: null, problems: [`cutscene ${id}: HTTP ${res.status}`] };
    const out = cleanCutscene(await res.json());
    if (out.cutscene && out.cutscene.id !== id) out.problems.push(`cutscene ${id}: file id "${out.cutscene.id}" differs`);
    return out;
  } catch (err) {
    return { cutscene: null, problems: [`cutscene ${id}: ${err?.message ?? err}`] };
  }
}
