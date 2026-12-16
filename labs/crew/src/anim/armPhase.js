// STEEL MEN: Crew - phase of an animated arm and the stand / walk / run weights (block C57). PURE functions: no three.js,
// no DOM, no clock, no allocation - testable (dev/anim-test.html) and portable (a later Godot version reads the same data).
//
// [C121] the marks come from the RTS sections of data/rts/anim.json (MechAnimatorV2 marksOf): melee raiseFrom = ready =
// windup.from, hit = strike.to (the blow's tick), end = recover.to; aim holds raiseFrom = raise.from, ready = hit = end =
// hold.from. locomotion() below is no longer used by the V2 animator (gait strides), kept for the dev pages.
// An attack clip of the RTS is not played whole: it is cut into sections by four marks (seconds of the clip):
//   raiseFrom --(raise 0 -> 1)--> ready --(melee wind-up)--> hit --(shot / blow follow-through)--> end --(return)--> ready
// and each section is stretched onto the times of the simulation (arm.raise, arm.swingTimer, the shot interval).
//
//   const input = createArmInput();  const pose = createArmPose();
//   input.raise = 0.6; ...; armPhase(input, mark, attack, pose);   // -> pose.weight, pose.timeA, pose.timeB, pose.mixB
//
// pose.timeA / timeB = two times of the SAME clip, mixed by mixB (0 = only A). A cross-fade between two poses of one clip is
// needed where playing the clip backwards would look wrong (end of a punch -> back to the ready pose).

/** What the arm does (pose.phase; dev pages, tests) */
export const ARM_PHASE = Object.freeze({
  DOWN: 0,      // hanging: only the walk / stand layer moves it
  RAISE: 1,     // coming up (raiseFrom -> ready) or going down (weight falls)
  READY: 2,     // up, ready (ready pose)
  WINDUP: 3,    // melee: wind-up ready -> hit (arm.swingTimer)
  SHOT: 4,      // hit -> end after a shot / blow
  BEAM: 5,      // laser on: holds the hit pose
  RETURN: 6,    // end -> ready cross-fade
});

/** State of one arm as the animation needs it (filled by ArmTracker from the simulation, or by hand on the dev pages) */
export function createArmInput() {
  return {
    alive: true,          // false = shot off / no weapon: the attack layer is off
    raise: 0,             // 0 hanging .. 1 up (interpolated arm.raise)
    swing: -1,            // melee wind-up progress 0..1 (1 = the blow lands), -1 = none
    sinceFire: Infinity,  // s since the last shot / blow (Infinity = none yet); negative = not visible yet
    prevGap: Infinity,    // s between the last two shots (restart cross-fade), Infinity = no shot before
    interval: 0,          // s between shots of the weapon (0 = unknown: natural length)
    beamOn: false,        // laser: beam on
    sinceBeamOff: Infinity,   // laser: s since the beam went off
    variant: -1,          // [C121] melee variant chosen by the simulation (arm.meleeVariant), -1 = none / unknown
  };
}

/** Result of armPhase */
export function createArmPose() {
  return { phase: ARM_PHASE.DOWN, weight: 0, timeA: 0, timeB: 0, mixB: 0 };
}

const clamp01 = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);
/** smoothstep: arm raise feels eased in and out */
export const smooth01 = (x) => { const t = clamp01(x); return t * t * (3 - 2 * t); };

/**
 * Seconds the shot section (hit -> end) takes: its natural length, shortened to the shot interval, but never faster than
 * attack.maxSpeedup times the clip.
 */
export function shotSeconds(mark, interval, attack) {
  const natural = mark.end - mark.hit;
  if (natural <= 0) return 0;
  const s = interval > 0 && interval < natural ? interval : natural;
  const fastest = natural / attack.maxSpeedup;
  return s < fastest ? fastest : s;
}

/**
 * [C71] Seconds of the end -> ready cross-fade of a clip entry: its own returnSeconds (set clips whose ready pose is far
 * from the follow-through end: hammer behind the back, data sets.<Set>.returnSeconds) or the data attack block's.
 */
export const returnSecondsOf = (mark, attack) => (mark.returnSeconds > 0 ? mark.returnSeconds : attack.returnSeconds);

/** Section after a shot (k s after it, k >= 0) into pose (times as if the arm were fully up) */
function afterShot(mark, k, shot, attack, pose) {
  const ret = returnSecondsOf(mark, attack);
  if (shot > 0 && k < shot) {
    pose.phase = ARM_PHASE.SHOT;
    pose.timeA = mark.hit + (mark.end - mark.hit) * (k / shot);
    pose.mixB = 0;
  } else if (ret > 0 && k < shot + ret) {
    pose.phase = ARM_PHASE.RETURN;
    pose.timeA = mark.end;
    pose.timeB = mark.ready;
    pose.mixB = smooth01((k - shot) / ret);
  } else {
    pose.phase = ARM_PHASE.READY;
    pose.timeA = mark.ready;
    pose.mixB = 0;
  }
}

/**
 * Pose of one arm's attack layer.
 * @param {object} input   createArmInput()
 * @param {{raiseFrom:number, ready:number, hit:number, end:number}} mark  clip marks (s)
 * @param {{maxSpeedup:number, returnSeconds:number, restartBlend:number, laserTailSeconds:number}} attack  data attack block
 * @param {object} pose    createArmPose() (written)
 * @param {boolean} [laser]  the weapon is a beam (sinceFire is ignored, beamOn / sinceBeamOff drive it)
 */
export function armPhase(input, mark, attack, pose, laser = false) {
  const e = smooth01(input.raise);
  pose.timeB = mark.ready;
  pose.mixB = 0;
  if (!input.alive || e <= 0) {
    pose.phase = ARM_PHASE.DOWN;
    pose.weight = 0;
    pose.timeA = mark.raiseFrom;
    return pose;
  }
  pose.weight = e;

  // 1) the pose as if the arm were fully up
  if (input.swing >= 0) {
    pose.phase = ARM_PHASE.WINDUP;
    pose.timeA = mark.ready + (mark.hit - mark.ready) * clamp01(input.swing);
  } else if (laser) {
    const tail = Math.min(attack.laserTailSeconds, mark.end - mark.hit);
    if (input.beamOn) { pose.phase = ARM_PHASE.BEAM; pose.timeA = mark.hit; }
    else if (input.sinceBeamOff >= 0 && Number.isFinite(input.sinceBeamOff)) afterShot(mark, input.sinceBeamOff, tail, attack, pose);
    else { pose.phase = ARM_PHASE.READY; pose.timeA = mark.ready; }
  } else if (input.sinceFire >= 0 && Number.isFinite(input.sinceFire)) {
    const shot = shotSeconds(mark, input.interval, attack);
    afterShot(mark, input.sinceFire, shot, attack, pose);
    // the next shot came before the previous one's section was over: short cross-fade from where it was to the new one
    if (attack.restartBlend > 0 && input.sinceFire < attack.restartBlend && Number.isFinite(input.prevGap)) {
      const nowA = pose.timeA;
      const gap = input.prevGap;
      let prev = mark.ready;
      if (gap < shot) prev = mark.hit + (mark.end - mark.hit) * (gap / shot);
      else if (gap < shot + returnSecondsOf(mark, attack)) prev = smooth01((gap - shot) / returnSecondsOf(mark, attack)) < 0.5 ? mark.end : mark.ready;
      pose.timeA = prev;
      pose.timeB = nowA;
      pose.mixB = smooth01(input.sinceFire / attack.restartBlend);
    }
  } else {
    pose.phase = ARM_PHASE.READY;
    pose.timeA = mark.ready;
  }

  // 2) not fully up (rising / lowering): the ready part of the pose is replaced by the rise section
  if (e < 1) {
    const rise = mark.raiseFrom + (mark.ready - mark.raiseFrom) * e;
    pose.timeA = rise + e * (pose.timeA - mark.ready);
    pose.timeB = rise + e * (pose.timeB - mark.ready);
    if (pose.phase === ARM_PHASE.READY) pose.phase = ARM_PHASE.RAISE;
  }
  return pose;
}

/** Stand / walk / run weights and the clip rate (written by locomotion()) */
export function createLocomotion() {
  return { stand: 1, walk: 0, run: 0, walkRate: 0, runRate: 0 };
}

/**
 * Target stand / walk / run weights for a mech speed (pure; the animator eases towards them).
 * @param {number} speed   m/s along the legs (+ forward, - backward; side steps: give the signed length of the velocity)
 * @param {number} scale   metres per model unit of the mech type (MechType.scale)
 * @param {object} loco    data locomotion block
 * @param {object} out     createLocomotion()
 */
export function locomotion(speed, scale, loco, out) {
  const a = speed < 0 ? -speed : speed;
  const sign = speed < 0 ? -1 : 1;
  // walk blends in from moveStartShare x moveFrom over moveFrom m/s (stand below)
  const moving = clamp01((a - loco.moveFrom * (loco.moveStartShare ?? 0)) / (loco.moveFrom > 0 ? loco.moveFrom : 1));
  const run = loco.runTo > loco.runFrom ? clamp01((a - loco.runFrom) / (loco.runTo - loco.runFrom)) : (a >= loco.runFrom ? 1 : 0);
  out.stand = 1 - moving;
  out.walk = moving * (1 - run);
  out.run = moving * run;
  const u = scale > 0 ? a / scale : 0;   // model units per second
  out.walkRate = sign * clipRate(u, loco.walkRefSpeed, loco);
  out.runRate = sign * clipRate(u, loco.runRefSpeed, loco);
  return out;
}

/** Playback rate of a move clip at u model units / s (ref = speed of rate 1), clamped to minRate..maxRate */
function clipRate(u, ref, loco) {
  const r = ref > 0 ? u / ref : 1;
  return r < loco.minRate ? loco.minRate : r > loco.maxRate ? loco.maxRate : r;
}
