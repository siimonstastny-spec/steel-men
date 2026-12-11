// STEEL MEN: Crew - source references of the animation sections (block C57, user 2026-12-10: "when cutting animations,
// keep a reference to the original animation and to the piece that was taken out and used, so that it can be swapped
// when RTS changes its animations").
//
// Rules this file enforces:
//   - a section is NEVER baked into a new clip or file: data/animation.json names the ORIGINAL RTS clip and the range
//     (from / to, s of that clip); MechAnimator plays the original clip between those times;
//   - every used clip has a reference in data.clips: skeleton file, clip name (= key), duration, fingerprint
//     (tracks, keys, sum - see clipFingerprint); verifySources() compares it with the loaded skeleton and returns warnings
//     naming the clip and every section cut from it. Nothing throws: a changed clip still plays (maybe wrongly), a missing
//     one leaves the arm on walk / stand.
//
// Pure (no three.js, no DOM): clips are read through their duck-typed fields (duration, tracks[].times / .values), so the
// same code runs in AnimLibrary, dev/anim-test.html and dev/anim-lab.html.
import { ANIM_SOURCE } from '../config/anim.js';

/** Sections of a weapon clip entry, in play order */
export const SECTION_NAMES = ['raise', 'windup', 'shot'];

/**
 * Fingerprint of a clip: { duration, tracks, keys, sum }. tracks = number of tracks (one per glTF channel), keys = all
 * keyframes, sum = sum of |value| over all keyframe values. Cheap, order-independent and robust to float rounding; it
 * changes when the animator re-keys, retimes or edits any pose of the clip.
 */
export function clipFingerprint(clip) {
  let keys = 0;
  let sum = 0;
  for (const t of clip.tracks) {
    keys += t.times.length;
    const v = t.values;
    for (let i = 0; i < v.length; i++) sum += Math.abs(v[i]);
  }
  return { duration: clip.duration, tracks: clip.tracks.length, keys, sum };
}

/** Fingerprint rounded as written into data/animation.json 'clips' (anim-lab prints it) */
export function roundFingerprint(fp, file) {
  const r = (x, d) => Number(x.toFixed(d));
  return { file, duration: r(fp.duration, ANIM_SOURCE.timeDecimals), tracks: fp.tracks, keys: fp.keys,
    sum: r(fp.sum, ANIM_SOURCE.sumDecimals) };
}

/** Differences of a measured fingerprint from the reference (empty = same clip) */
export function compareFingerprint(ref, fp) {
  const out = [];
  if (Math.abs(ref.duration - fp.duration) > ANIM_SOURCE.durationEps) out.push(`duration ${ref.duration} -> ${fp.duration.toFixed(4)} s`);
  if (ref.tracks !== fp.tracks) out.push(`tracks ${ref.tracks} -> ${fp.tracks}`);
  if (ref.keys !== fp.keys) out.push(`keys ${ref.keys} -> ${fp.keys}`);
  if (Math.abs(ref.sum - fp.sum) > ANIM_SOURCE.sumRelEps * Math.max(1, Math.abs(ref.sum))) out.push(`sum ${ref.sum} -> ${fp.sum.toFixed(3)}`);
  return out;
}

/**
 * Marks used by armPhase (raiseFrom / ready / hit / end) from the sections of a weapon clip entry, written onto the entry
 * itself (entry.raiseFrom...). Returns a list of problems (empty = fine). raise and shot are required; windup (melee) must
 * join them: windup.from = raise.to, windup.to = shot.from.
 */
export function applySections(entry, where) {
  const problems = [];
  const s = entry.sections;
  const ok = (x) => x && Number.isFinite(x.from) && Number.isFinite(x.to) && x.from <= x.to;
  if (!s || !ok(s.raise) || !ok(s.shot)) {
    problems.push(`${where} ${entry.clip}: sections raise / shot missing or from > to`);
    entry.raiseFrom = 0; entry.ready = 0; entry.hit = 0; entry.end = 0;
    return problems;
  }
  entry.raiseFrom = s.raise.from;
  entry.ready = s.raise.to;
  entry.hit = s.shot.from;
  entry.end = s.shot.to;
  if (entry.hit < entry.ready) problems.push(`${where} ${entry.clip}: shot.from ${entry.hit} before raise.to ${entry.ready}`);
  if (s.windup) {
    const eps = ANIM_SOURCE.durationEps;
    if (!ok(s.windup) || Math.abs(s.windup.from - entry.ready) > eps || Math.abs(s.windup.to - entry.hit) > eps) {
      problems.push(`${where} ${entry.clip}: windup ${s.windup.from}..${s.windup.to} does not join raise.to ${entry.ready} and shot.from ${entry.hit}`);
    }
  }
  return problems;
}

/** Writes the sections of marks back (anim-lab: edited marks -> data); keeps windup when the entry had one */
export function sectionsFromMarks(mark, hadWindup) {
  const r = (x) => Number(x.toFixed(ANIM_SOURCE.sectionDecimals));
  const out = { raise: { from: r(mark.raiseFrom), to: r(mark.ready) } };
  if (hadWindup) out.windup = { from: r(mark.ready), to: r(mark.hit) };
  out.shot = { from: r(mark.hit), to: r(mark.end) };
  return out;
}

/** Every weapon clip entry of the data: [{ type, side, index, entry }] (skips _comment keys) */
export function weaponEntries(data) {
  const out = [];
  for (const [type, w] of Object.entries(data.weapons ?? {})) {
    if (type.startsWith('_') || !w || typeof w !== 'object') continue;
    for (const side of ['armL', 'armR']) (w[side] ?? []).forEach((entry, index) => out.push({ type, side, index, entry }));
  }
  return out;
}

/** [C71] Every measured set clip entry of the data (data.sets.<Set>.armL / armR): [{ set, side, index, entry }] */
export function setEntries(data) {
  const out = [];
  for (const [set, s] of Object.entries(data.sets ?? {})) {
    if (set.startsWith('_') || !s || typeof s !== 'object') continue;
    for (const side of ['armL', 'armR']) (s[side] ?? []).forEach((entry, index) => out.push({ set, side, index, entry }));
  }
  return out;
}

/** [C71] Every clip entry with sections (weapons + sets): [{ where ('weapons.melee.armR[0]' / 'sets.HammerHand.armR[1]'), entry }] */
export function clipEntries(data) {
  return [
    ...weaponEntries(data).map(({ type, side, index, entry }) => ({ where: `weapons.${type}.${side}[${index}]`, entry })),
    ...setEntries(data).map(({ set, side, index, entry }) => ({ where: `sets.${set}.${side}[${index}]`, entry })),
  ];
}

/** Where a clip is used: locomotion keys, weapon and set sections, as text for warnings */
function usesOf(data, name) {
  const uses = [];
  for (const k of ['stand', 'walk', 'run']) if (data.locomotion?.[k] === name) uses.push(`locomotion.${k}`);
  for (const { where, entry } of clipEntries(data)) {
    if (entry.clip !== name) continue;
    const secs = Object.keys(entry.sections ?? {}).map((s) => `${s} ${entry.sections[s].from}..${entry.sections[s].to}`);
    uses.push(`${where} (${secs.join(', ')})`);
  }
  return uses;
}

/**
 * Normalises the weapon and [C71] set entries (applySections) and checks every used clip against its source reference.
 * @param {object} data   data/animation.json (weapon / set entries get raiseFrom / ready / hit / end)
 * @param {(name: string) => object|undefined} getClip  clip of the loaded skeleton by name
 * @returns {string[]} warnings (empty = every reference matches); each names the clip and the sections cut from it
 */
export function verifySources(data, getClip) {
  const warnings = [];
  const used = new Set();
  for (const k of ['stand', 'walk', 'run']) if (data.locomotion?.[k]) used.add(data.locomotion[k]);
  for (const { where, entry } of clipEntries(data)) {
    used.add(entry.clip);
    warnings.push(...applySections(entry, where));
  }
  const refs = data.clips ?? {};
  for (const name of used) {
    const ref = refs[name];
    const clip = getClip(name);
    const uses = usesOf(data, name).join('; ');
    if (!ref) { warnings.push(`clip "${name}": no source reference in data.clips (used by ${uses})`); }
    else if (ref.file && ref.file !== data.skeleton) warnings.push(`clip "${name}": reference file ${ref.file} is not the loaded skeleton ${data.skeleton}`);
    if (!clip) { warnings.push(`clip "${name}": missing in the skeleton (used by ${uses})`); continue; }
    if (ref) {
      const diff = compareFingerprint(ref, clipFingerprint(clip));
      if (diff.length) warnings.push(`clip "${name}" changed in RTS (${diff.join(', ')}): re-measure ${uses}`);
    }
    for (const { where, entry } of clipEntries(data)) {
      if (entry.clip === name && entry.end > clip.duration + ANIM_SOURCE.durationEps) {
        warnings.push(`${where} ${name}: shot.to ${entry.end} past the clip end ${clip.duration.toFixed(4)} s`);
      }
    }
  }
  return warnings;
}
