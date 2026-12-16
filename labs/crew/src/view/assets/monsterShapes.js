// STEEL MEN: Crew - procedural shapes of the Defense monsters (block C25): THE one place that says what a monster
// family looks like. data/defense.json monsters.<id>.view.family picks a family here; size always comes from the data
// (height / radius of the type, the tier's size), so a shape is authored in a unit space:
//   y 0..1 = the monster's height, x / z in the same unit, front = -Z (yaw 0 faces -Z, as the simulation).
// When real models come (free / own GLB), a family gets a model instead of `parts` - MonstersView only needs bones
// (pivots + animation) and a list of instanced pieces per bone, so the swap stays inside this file and the loader.
// [C80] A family with `model: { file, footprint }` is drawn from models/monsters/<file>.glb (MonsterModels.js; made by
// blender/monsters/build_monster.py, docs/monsters/GUIDE.md) once it has loaded: the GLB brings its own bone pivots
// and parents (they may differ from `bones` below), its pieces and growths; `anim` / `gait` stay from here (an
// optional `model.anim` overrides single keys). Until the model loads, or when it is missing / broken, the procedural
// `bones` + `parts` below are drawn (the fallback). model.footprint = the model's authored radius (as `footprint`),
// set to type radius / height so the model is not stretched sideways (width 1).
//
// Family = {
//   footprint   authored radius in unit space: the shape is stretched sideways by (type radius / height) / footprint
//               (clamped, DEFENSE_VIEW.widthMin / widthMax)
//   gait        'biped' (legL / legR swing opposite) | 'quad' (legL + legBR against legR + legBL)
//               | [C119] 'animal' (Defense quadrupeds with a model whose legs are chains leg -> shin -> paw: a 4-beat
//               walk, trot / gallop by speed, IK legs with the paw flat on the ground, heel lift, paw fold, spine /
//               head / tail motion, steps matched to the real speed; without the chain bones - the procedural
//               fallback - it moves like 'quad'). Keys in anim.animal (below). 'quad' / 'biped' are unchanged.
//   anim.animal [C119] stride [walk, trot, gallop] = ground covered per gait cycle (unit lengths), duty [..] = share of
//               the cycle a paw is on the ground, lift [..] = paw lift (unit heights), gaitAt [trot, gallop] = walk
//               share (speed / type speed) where trot / gallop take over (null = walk only), fold [fore, hind] = paw
//               fold in the swing (deg, - = toes back), toe [fore, hind] = toe front ahead of the paw pivot (unit; the
//               paw rolls over it), bob (height share), roll / yaw / pitch (deg: spine roll, side flex, gallop rock),
//               headNod (deg), headYaw (share of the spine yaw the head turns back), tailYaw / tailLift (deg),
//               armSwing (deg, upright torso on four legs: Colossus), sac { bob, roll, lag } (spitter: the sac bone
//               wobbles behind the steps; lag in rad)
//   anim.human  [C119] (bipeds, optional): twist = torso yaw with the arm swing (deg), headYaw = share the head turns
//               back, matchStride = the step length follows the leg swing (no sliding feet at any speed)
//   bones       { name: { at: [x, y, z] pivot, parent } } - parent 'root' (ground frame) or another bone, listed after it
//   anim        stepShare = step length in heights (walk cycle), legSwing / armSwing deg at full speed, bob = body bounce
//               (height share), sway = roll deg, lean = forward lean deg at full speed, tailSway deg,
//               windup / attack = pose per bone, deg about X (+ = arm forward / up, body / head top backwards, jaw closed
//               -> open is negative) or [x, z] (z = roll, + = to the left). WINDUP eases into `windup`, ATTACK snaps to
//               `attack`, RECOVER eases back to rest. Ranged families: windup = charging, attack = the shot.
//   parts       { g: geometry 'box' | 'ball' | 'cone' | 'cyl' (unit size 1, cone tip +Y), m: role, b: bone,
//                 p: centre [x, y, z] in the rest pose, s: size [x, y, z], r: rotation [x, y, z] deg (optional),
//                 t: growth level 1..4 (drawn from that tier's DEFENSE_VIEW.tiers.*.growth; optional),
//                 f: flags - 'd' detail (dropped beyond the graphics LOD distance), 'g' grows during the wind-up,
//                 c: own colour (hex) of a glow part (acid sac, plasma orb) instead of the tier glow }
//   roles: 'skin' (type colour x tier tint), 'dark' (skin x darkShare), 'bone' (tier bone colour) - lit;
//          'glow' (tier glow, unlit, flares to the warn colour in the wind-up), 'claw' (tier bone, unlit, turns to the
//          warn colour in the wind-up: the strike is readable)
// Monsters are enslaved, twisted races (docs/lore.md): organic, asymmetric, nothing like the robots. The boss is a Tyrant.

export const MONSTER_SHAPES = Object.freeze({
  // thrall: a hunched knuckle-walker, one swollen claw arm, one withered arm, head sunk forward
  crawler: {
    footprint: 0.42,
    gait: 'biped',
    // [C80] Thrall model (Hunyuan3D shape, no jaw bone - the jaw keys of anim do nothing on it); footprint = 3.8 / 8.5
    model: { file: 'thrall', footprint: 0.447 },
    bones: {
      body: { at: [0, 0.42, 0.06], parent: 'root' },
      head: { at: [0.04, 0.70, -0.2], parent: 'body' },
      jaw: { at: [0.05, 0.665, -0.27], parent: 'head' },
      armL: { at: [-0.27, 0.70, -0.04], parent: 'body' },
      armR: { at: [0.24, 0.65, -0.02], parent: 'body' },
      legL: { at: [-0.13, 0.40, 0.08], parent: 'root' },
      legR: { at: [0.13, 0.40, 0.08], parent: 'root' },
    },
    anim: {
      stepShare: 0.45, legSwing: 28, armSwing: 22, bob: 0.03, sway: 5, lean: 10, tailSway: 0,
      human: { twist: 7, headYaw: 0.7, matchStride: true },   // [C119]
      windup: { body: 14, head: 22, jaw: -30, armL: [150, -15], armR: [100, 10] },
      attack: { body: -22, head: -10, jaw: -20, armL: [40, 0], armR: [30, 0] },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.58, -0.04], s: [0.52, 0.40, 0.46], r: [-25, 0, 8] },
      { g: 'ball', m: 'dark', b: 'body', p: [0.02, 0.45, -0.06], s: [0.36, 0.26, 0.34] },
      { g: 'ball', m: 'skin', b: 'body', p: [-0.1, 0.72, 0.1], s: [0.3, 0.24, 0.28], r: [0, 0, -15] },
      { g: 'box', m: 'dark', b: 'body', p: [0, 0.4, 0.06], s: [0.3, 0.12, 0.22] },
      { g: 'ball', m: 'skin', b: 'head', p: [0.05, 0.71, -0.3], s: [0.2, 0.17, 0.22] },
      { g: 'ball', m: 'glow', b: 'head', p: [-0.01, 0.73, -0.4], s: [0.045, 0.045, 0.04] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.1, 0.74, -0.39], s: [0.03, 0.03, 0.03] },
      { g: 'box', m: 'dark', b: 'jaw', p: [0.05, 0.645, -0.33], s: [0.14, 0.05, 0.14] },
      { g: 'cone', m: 'claw', b: 'jaw', p: [0.05, 0.672, -0.39], s: [0.1, 0.04, 0.03], r: [180, 0, 0], f: 'd' },
      // swollen left arm with two claws
      { g: 'cyl', m: 'skin', b: 'armL', p: [-0.3, 0.56, -0.08], s: [0.13, 0.3, 0.13], r: [15, 0, -8] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.32, 0.33, -0.14], s: [0.17, 0.24, 0.17] },
      { g: 'cone', m: 'claw', b: 'armL', p: [-0.34, 0.17, -0.2], s: [0.05, 0.12, 0.05], r: [160, 0, 0] },
      { g: 'cone', m: 'claw', b: 'armL', p: [-0.27, 0.17, -0.18], s: [0.04, 0.1, 0.04], r: [160, 0, 10], f: 'd' },
      // withered right arm
      { g: 'cyl', m: 'skin', b: 'armR', p: [0.26, 0.53, -0.06], s: [0.08, 0.24, 0.08], r: [10, 0, 10] },
      { g: 'ball', m: 'dark', b: 'armR', p: [0.28, 0.38, -0.1], s: [0.1, 0.12, 0.1] },
      { g: 'cone', m: 'claw', b: 'armR', p: [0.28, 0.3, -0.12], s: [0.03, 0.08, 0.03], r: [170, 0, 0], f: 'd' },
      { g: 'ball', m: 'skin', b: 'legL', p: [-0.14, 0.28, 0.08], s: [0.15, 0.26, 0.16] },
      { g: 'box', m: 'dark', b: 'legL', p: [-0.15, 0.06, 0.02], s: [0.14, 0.12, 0.22] },
      { g: 'ball', m: 'skin', b: 'legR', p: [0.14, 0.28, 0.08], s: [0.13, 0.24, 0.14] },
      { g: 'box', m: 'dark', b: 'legR', p: [0.15, 0.06, 0.03], s: [0.12, 0.12, 0.2] },
      // growths by tier
      { g: 'cone', m: 'bone', b: 'body', p: [-0.12, 0.86, 0.12], s: [0.05, 0.12, 0.05], r: [-20, 0, 10], t: 1 },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.02, 0.84, 0.16], s: [0.05, 0.12, 0.05], r: [-30, 0, -10], t: 1 },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.02, 0.8, -0.28], s: [0.04, 0.12, 0.04], r: [-35, 0, 20], t: 2 },
      { g: 'cone', m: 'bone', b: 'head', p: [0.12, 0.8, -0.27], s: [0.04, 0.12, 0.04], r: [-35, 0, -25], t: 2 },
      { g: 'cone', m: 'bone', b: 'armL', p: [-0.33, 0.76, -0.04], s: [0.06, 0.14, 0.06], r: [0, 0, 30], t: 3 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.1, 0.78, 0.06], s: [0.05, 0.14, 0.05], r: [-25, 0, -20], t: 3 },
      { g: 'ball', m: 'glow', b: 'body', p: [-0.18, 0.62, 0.15], s: [0.06, 0.06, 0.05], t: 4 },
      { g: 'ball', m: 'glow', b: 'body', p: [0.13, 0.55, 0.13], s: [0.05, 0.05, 0.04], t: 4 },
    ],
  },

  // runner: a long, low hound with an uneven gait, open jaw and a whip tail
  hound: {
    footprint: 0.5,
    gait: 'animal',   // [C119] was 'quad'
    // [C80] Runner model (its left hind leg = the right one mirrored, the Hunyuan stub cut away); footprint = 3.4 / 7
    model: { file: 'runner', footprint: 0.486 },
    bones: {
      body: { at: [0, 0.55, 0], parent: 'root' },
      head: { at: [0, 0.62, -0.42], parent: 'body' },
      jaw: { at: [0, 0.57, -0.5], parent: 'head' },
      tail: { at: [0, 0.6, 0.42], parent: 'body' },
      legL: { at: [-0.14, 0.5, -0.28], parent: 'root' },
      legR: { at: [0.14, 0.5, -0.28], parent: 'root' },
      legBL: { at: [-0.14, 0.5, 0.28], parent: 'root' },
      legBR: { at: [0.14, 0.5, 0.3], parent: 'root' },
    },
    anim: {
      stepShare: 0.35, legSwing: 34, armSwing: 0, bob: 0.04, sway: 3, lean: 6, tailSway: 18,
      // [C119] the raptor-hound walks slowly, trots and gallops at its full speed (review_gait in build_monster.py
      // copies the walk values for the review frames)
      animal: {
        stride: [0.6, 0.9, 1.3], duty: [0.68, 0.5, 0.36], lift: [0.07, 0.09, 0.12], gaitAt: [0.45, 0.8],
        fold: [-70, -35], toe: [0.15, 0.12], bob: 0.012, roll: 2, yaw: 3, pitch: 4, headNod: 4, headYaw: 0.6,
        tailYaw: 12, tailLift: 8,
      },
      windup: { body: 12, head: 15, jaw: -40, legL: 60, legR: 55, tail: 20 },
      attack: { body: -18, head: -15, jaw: -10, legL: -20, legR: -20, tail: -10 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.58, -0.18], s: [0.34, 0.32, 0.42], r: [-8, 0, 0] },
      { g: 'ball', m: 'skin', b: 'body', p: [0.02, 0.55, 0.18], s: [0.28, 0.26, 0.4] },
      { g: 'box', m: 'dark', b: 'body', p: [0, 0.48, 0], s: [0.22, 0.12, 0.5] },
      { g: 'ball', m: 'dark', b: 'body', p: [0.1, 0.66, 0.12], s: [0.14, 0.12, 0.16] },
      { g: 'cone', m: 'bone', b: 'body', p: [0, 0.74, -0.1], s: [0.05, 0.1, 0.05], r: [-20, 0, 0], f: 'd' },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.64, -0.56], s: [0.2, 0.17, 0.3] },
      { g: 'ball', m: 'glow', b: 'head', p: [-0.06, 0.68, -0.66], s: [0.04, 0.04, 0.04] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.07, 0.67, -0.65], s: [0.03, 0.03, 0.03] },
      { g: 'box', m: 'dark', b: 'jaw', p: [0, 0.56, -0.6], s: [0.14, 0.05, 0.24] },
      { g: 'cone', m: 'claw', b: 'jaw', p: [0, 0.585, -0.7], s: [0.11, 0.05, 0.04], r: [180, 0, 0], f: 'd' },
      { g: 'cone', m: 'skin', b: 'tail', p: [0, 0.66, 0.58], s: [0.06, 0.36, 0.06], r: [70, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.15, 0.32, -0.28], s: [0.09, 0.34, 0.09] },
      { g: 'cone', m: 'claw', b: 'legL', p: [-0.15, 0.08, -0.31], s: [0.07, 0.15, 0.07], r: [180, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.15, 0.32, -0.28], s: [0.07, 0.34, 0.07] },
      { g: 'cone', m: 'claw', b: 'legR', p: [0.15, 0.08, -0.31], s: [0.06, 0.15, 0.06], r: [180, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.15, 0.32, 0.28], s: [0.07, 0.34, 0.07] },
      { g: 'cone', m: 'dark', b: 'legBL', p: [-0.15, 0.08, 0.26], s: [0.06, 0.15, 0.06], r: [180, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.15, 0.32, 0.3], s: [0.08, 0.34, 0.08] },
      { g: 'cone', m: 'dark', b: 'legBR', p: [0.15, 0.08, 0.28], s: [0.06, 0.15, 0.06], r: [180, 0, 0] },
      { g: 'cone', m: 'bone', b: 'body', p: [0, 0.75, 0.08], s: [0.05, 0.11, 0.05], r: [-15, 0, 0], t: 1 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.02, 0.72, 0.26], s: [0.04, 0.1, 0.04], r: [-10, 0, 0], t: 1 },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.07, 0.74, -0.52], s: [0.04, 0.12, 0.04], r: [-40, 0, 15], t: 2 },
      { g: 'cone', m: 'bone', b: 'head', p: [0.07, 0.73, -0.52], s: [0.03, 0.1, 0.03], r: [-40, 0, -15], t: 2 },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.14, 0.66, -0.12], s: [0.05, 0.13, 0.05], r: [0, 0, 35], t: 3 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.14, 0.64, 0.14], s: [0.05, 0.13, 0.05], r: [0, 0, -35], t: 3 },
      { g: 'ball', m: 'glow', b: 'body', p: [-0.1, 0.62, 0.2], s: [0.05, 0.05, 0.05], t: 4 },
      { g: 'ball', m: 'glow', b: 'body', p: [0.12, 0.6, -0.2], s: [0.04, 0.04, 0.04], t: 4 },
    ],
  },

  // brute: a mountain of muscle with a tiny head, uneven shoulders and fists that drag
  ogre: {
    footprint: 0.5,
    gait: 'biped',
    // [C89] Brute model (shoulder plates turn with the arms, no jaw bone - the jaw keys of anim do nothing on it);
    // footprint = 5.2 / 10.5
    model: { file: 'brute', footprint: 0.495 },
    bones: {
      body: { at: [0, 0.4, 0.04], parent: 'root' },
      head: { at: [0, 0.8, -0.12], parent: 'body' },
      jaw: { at: [0, 0.765, -0.18], parent: 'head' },
      armL: { at: [-0.36, 0.74, -0.02], parent: 'body' },
      armR: { at: [0.33, 0.72, 0], parent: 'body' },
      legL: { at: [-0.16, 0.36, 0.06], parent: 'root' },
      legR: { at: [0.16, 0.36, 0.06], parent: 'root' },
    },
    anim: {
      stepShare: 0.4, legSwing: 20, armSwing: 14, bob: 0.025, sway: 6, lean: 6, tailSway: 0,
      human: { twist: 6, headYaw: 0.7, matchStride: true },   // [C119]
      windup: { body: 18, head: 10, jaw: -20, armL: [165, -20], armR: [165, 20] },
      attack: { body: -25, head: -5, jaw: -10, armL: [55, 0], armR: [55, 0] },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.6, -0.02], s: [0.7, 0.42, 0.5], r: [-12, 0, 4] },
      { g: 'ball', m: 'dark', b: 'body', p: [0, 0.44, -0.08], s: [0.46, 0.26, 0.36] },
      { g: 'ball', m: 'skin', b: 'body', p: [-0.26, 0.78, 0.02], s: [0.3, 0.22, 0.3] },
      { g: 'ball', m: 'skin', b: 'body', p: [0.24, 0.75, 0.04], s: [0.22, 0.18, 0.24] },
      { g: 'box', m: 'bone', b: 'body', p: [-0.22, 0.86, 0.04], s: [0.22, 0.06, 0.2], r: [0, 0, -15] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.82, -0.2], s: [0.16, 0.14, 0.18] },
      { g: 'ball', m: 'glow', b: 'head', p: [-0.035, 0.84, -0.29], s: [0.03, 0.03, 0.03] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.04, 0.835, -0.285], s: [0.025, 0.025, 0.025] },
      { g: 'box', m: 'dark', b: 'jaw', p: [0, 0.77, -0.24], s: [0.14, 0.05, 0.12] },
      { g: 'cone', m: 'claw', b: 'jaw', p: [-0.05, 0.8, -0.3], s: [0.03, 0.08, 0.03], r: [-20, 0, 0], f: 'd' },
      { g: 'cone', m: 'claw', b: 'jaw', p: [0.05, 0.8, -0.3], s: [0.03, 0.08, 0.03], r: [-20, 0, 0], f: 'd' },
      { g: 'cyl', m: 'skin', b: 'armL', p: [-0.4, 0.58, -0.04], s: [0.16, 0.3, 0.16], r: [10, 0, -6] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.42, 0.34, -0.08], s: [0.2, 0.26, 0.2] },
      { g: 'ball', m: 'dark', b: 'armL', p: [-0.43, 0.16, -0.1], s: [0.22, 0.16, 0.22] },
      { g: 'cone', m: 'claw', b: 'armL', p: [-0.43, 0.13, -0.22], s: [0.05, 0.1, 0.05], r: [100, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'armR', p: [0.36, 0.57, -0.02], s: [0.13, 0.28, 0.13], r: [10, 0, 6] },
      { g: 'ball', m: 'skin', b: 'armR', p: [0.38, 0.35, -0.06], s: [0.17, 0.24, 0.17] },
      { g: 'ball', m: 'dark', b: 'armR', p: [0.39, 0.18, -0.08], s: [0.19, 0.14, 0.19] },
      { g: 'cone', m: 'claw', b: 'armR', p: [0.39, 0.15, -0.19], s: [0.04, 0.09, 0.04], r: [100, 0, 0], f: 'd' },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.17, 0.22, 0.06], s: [0.16, 0.3, 0.16] },
      { g: 'box', m: 'dark', b: 'legL', p: [-0.17, 0.05, 0], s: [0.18, 0.1, 0.26] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.17, 0.22, 0.06], s: [0.15, 0.28, 0.15] },
      { g: 'box', m: 'dark', b: 'legR', p: [0.17, 0.05, 0.01], s: [0.17, 0.1, 0.24] },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.06, 0.86, 0.18], s: [0.06, 0.16, 0.06], r: [30, 0, 10], t: 1 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.1, 0.83, 0.18], s: [0.06, 0.14, 0.06], r: [35, 0, -10], t: 1 },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.06, 0.9, -0.18], s: [0.04, 0.12, 0.04], r: [-20, 0, 30], t: 2 },
      { g: 'cone', m: 'bone', b: 'head', p: [0.06, 0.9, -0.18], s: [0.04, 0.12, 0.04], r: [-20, 0, -30], t: 2 },
      { g: 'box', m: 'bone', b: 'armL', p: [-0.47, 0.36, -0.08], s: [0.06, 0.2, 0.16], t: 3 },
      { g: 'box', m: 'bone', b: 'armR', p: [0.43, 0.36, -0.06], s: [0.05, 0.18, 0.14], t: 3 },
      { g: 'box', m: 'glow', b: 'body', p: [-0.12, 0.62, -0.26], s: [0.04, 0.2, 0.02], r: [0, 0, 20], t: 4 },
      { g: 'box', m: 'glow', b: 'body', p: [0.14, 0.56, -0.25], s: [0.03, 0.16, 0.02], r: [0, 0, -30], t: 4 },
    ],
  },

  // spitter: an insect-like crawler under a bloated, glowing acid sac; the mouth swells before it spits
  spitter: {
    footprint: 0.45,
    gait: 'animal',   // [C119] was 'quad'
    // [C89] Spitter model: the top of the sac glows (role glow = tier glow, not the green `c` of the part below; it
    // flares to the warn colour in the wind-up) and is the weak spot. The model has a tail bone (the fallback none):
    // it sways a little and in the wind-up turns against the body so it stays on the ground. footprint = 3.4 / 7.5
    model: {
      file: 'spitter', footprint: 0.453,
      anim: { tailSway: 6, windup: { body: 10, head: 30, jaw: -45, tail: -10 } },
    },
    bones: {
      body: { at: [0, 0.45, 0.05], parent: 'root' },
      head: { at: [0, 0.6, -0.22], parent: 'body' },
      jaw: { at: [0, 0.61, -0.38], parent: 'head' },
      legL: { at: [-0.18, 0.42, -0.15], parent: 'root' },
      legR: { at: [0.18, 0.42, -0.15], parent: 'root' },
      legBL: { at: [-0.2, 0.42, 0.22], parent: 'root' },
      legBR: { at: [0.19, 0.42, 0.22], parent: 'root' },
    },
    anim: {
      stepShare: 0.35, legSwing: 26, armSwing: 0, bob: 0.02, sway: 3, lean: 4, tailSway: 0,
      // [C119] a careful insect-like walk only; the sac wobbles behind the steps
      animal: {
        stride: [0.45, 0.45, 0.45], duty: [0.7, 0.7, 0.7], lift: [0.05, 0.05, 0.05], gaitAt: null,
        fold: [-35, -25], toe: [0.06, -0.04], bob: 0.008, roll: 2, yaw: 2, pitch: 0, headNod: 3, headYaw: 0.5,
        tailYaw: 6, tailLift: 0, sac: { bob: 0.012, roll: 2, lag: 0.9 },
      },
      windup: { body: 10, head: 30, jaw: -45 },
      attack: { body: -8, head: -25, jaw: -50 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.5, -0.08], s: [0.36, 0.28, 0.36] },
      { g: 'ball', m: 'glow', b: 'body', p: [0.03, 0.68, 0.18], s: [0.42, 0.36, 0.44], f: 'g', c: 0x9cff3a },
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.46, 0.24], s: [0.3, 0.24, 0.32] },
      { g: 'box', m: 'dark', b: 'body', p: [-0.06, 0.6, 0.18], s: [0.03, 0.3, 0.4], r: [0, 0, 15], f: 'd' },
      { g: 'cyl', m: 'skin', b: 'head', p: [0, 0.6, -0.26], s: [0.1, 0.18, 0.1], r: [-50, 0, 0] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.66, -0.36], s: [0.18, 0.16, 0.2] },
      { g: 'ball', m: 'glow', b: 'head', p: [-0.05, 0.71, -0.43], s: [0.035, 0.035, 0.03] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.04, 0.72, -0.44], s: [0.03, 0.03, 0.03] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.0, 0.74, -0.41], s: [0.02, 0.02, 0.02], f: 'd' },
      { g: 'ball', m: 'glow', b: 'jaw', p: [0, 0.62, -0.45], s: [0.08, 0.07, 0.06], f: 'g', c: 0x9cff3a },
      { g: 'box', m: 'dark', b: 'jaw', p: [0, 0.595, -0.41], s: [0.12, 0.04, 0.12] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.25, 0.37, -0.17], s: [0.05, 0.2, 0.05], r: [0, 0, 35] },
      { g: 'cone', m: 'claw', b: 'legL', p: [-0.3, 0.14, -0.19], s: [0.05, 0.28, 0.05], r: [180, 0, -10] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.25, 0.37, -0.17], s: [0.05, 0.2, 0.05], r: [0, 0, -35] },
      { g: 'cone', m: 'claw', b: 'legR', p: [0.3, 0.14, -0.19], s: [0.05, 0.28, 0.05], r: [180, 0, 10] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.27, 0.37, 0.24], s: [0.05, 0.2, 0.05], r: [0, 0, 35] },
      { g: 'cone', m: 'dark', b: 'legBL', p: [-0.32, 0.14, 0.26], s: [0.05, 0.28, 0.05], r: [180, 0, -10] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.26, 0.37, 0.24], s: [0.06, 0.2, 0.06], r: [0, 0, -35] },
      { g: 'cone', m: 'dark', b: 'legBR', p: [0.31, 0.14, 0.26], s: [0.05, 0.28, 0.05], r: [180, 0, 10] },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.1, 0.62, -0.12], s: [0.04, 0.1, 0.04], r: [-20, 0, 25], t: 1 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.1, 0.62, -0.12], s: [0.04, 0.1, 0.04], r: [-20, 0, -25], t: 1 },
      { g: 'cone', m: 'bone', b: 'head', p: [0, 0.76, -0.34], s: [0.04, 0.12, 0.04], r: [-30, 0, 0], t: 2 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.1, 0.86, 0.2], s: [0.05, 0.12, 0.05], r: [10, 0, -20], t: 3 },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.06, 0.86, 0.12], s: [0.05, 0.12, 0.05], r: [-10, 0, 20], t: 3 },
      { g: 'ball', m: 'glow', b: 'body', p: [-0.15, 0.48, 0.28], s: [0.05, 0.05, 0.05], t: 4 },
    ],
  },

  // plasma caster: tall and thin, an elongated skull with a glowing third eye, plasma gathered between its hands
  caster: {
    footprint: 0.38,
    gait: 'biped',
    // [C89] Plasma caster model: stands in an A-pose (arms out, glowing plasma in the palms), third eye on the forehead,
    // no jaw bone (the jaw keys of anim do nothing on it); footprint = 3.2 / 8.5
    model: { file: 'plasma', footprint: 0.376 },
    bones: {
      body: { at: [0, 0.5, 0.02], parent: 'root' },
      head: { at: [0, 0.84, -0.04], parent: 'body' },
      jaw: { at: [0, 0.81, -0.08], parent: 'head' },
      armL: { at: [-0.17, 0.78, 0], parent: 'body' },
      armR: { at: [0.19, 0.77, 0.01], parent: 'body' },
      legL: { at: [-0.08, 0.48, 0.03], parent: 'root' },
      legR: { at: [0.08, 0.48, 0.03], parent: 'root' },
    },
    anim: {
      stepShare: 0.35, legSwing: 20, armSwing: 8, bob: 0.02, sway: 3, lean: 4, tailSway: 0,
      human: { twist: 5, headYaw: 0.7, matchStride: true },   // [C119]
      windup: { body: 8, head: 15, jaw: -20, armL: [90, -25], armR: [90, 25] },
      attack: { body: -10, head: -5, jaw: -30, armL: [100, -10], armR: [100, 10] },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.66, 0], s: [0.26, 0.3, 0.2], r: [0, 0, -4] },
      { g: 'cone', m: 'dark', b: 'body', p: [0, 0.5, 0.02], s: [0.2, 0.2, 0.18], r: [180, 0, 0] },
      { g: 'ball', m: 'glow', b: 'body', p: [0, 0.62, -0.22], s: [0.1, 0.1, 0.1], f: 'g', c: 0x8a6cff },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.08, 0.8, 0.1], s: [0.04, 0.2, 0.04], r: [30, 0, 15] },
      { g: 'cone', m: 'bone', b: 'body', p: [0.07, 0.82, 0.1], s: [0.04, 0.18, 0.04], r: [25, 0, -20] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.9, -0.04], s: [0.13, 0.18, 0.15], r: [-20, 0, 0] },
      { g: 'cone', m: 'skin', b: 'head', p: [0, 0.95, 0.06], s: [0.08, 0.18, 0.08], r: [70, 0, 0] },
      { g: 'ball', m: 'glow', b: 'head', p: [0, 0.955, -0.11], s: [0.05, 0.05, 0.04], f: 'g' },
      { g: 'ball', m: 'glow', b: 'head', p: [-0.04, 0.89, -0.11], s: [0.025, 0.02, 0.02], f: 'd' },
      { g: 'ball', m: 'glow', b: 'head', p: [0.035, 0.885, -0.11], s: [0.02, 0.02, 0.02], f: 'd' },
      { g: 'box', m: 'dark', b: 'jaw', p: [0, 0.82, -0.09], s: [0.07, 0.04, 0.07] },
      { g: 'cyl', m: 'skin', b: 'armL', p: [-0.2, 0.66, -0.04], s: [0.06, 0.24, 0.06], r: [20, 0, -10] },
      { g: 'cone', m: 'claw', b: 'armL', p: [-0.18, 0.53, -0.12], s: [0.05, 0.1, 0.05], r: [160, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'armR', p: [0.21, 0.65, -0.03], s: [0.055, 0.26, 0.055], r: [25, 0, 12] },
      { g: 'cone', m: 'claw', b: 'armR', p: [0.19, 0.51, -0.12], s: [0.05, 0.11, 0.05], r: [160, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.08, 0.26, 0.03], s: [0.06, 0.46, 0.06] },
      { g: 'box', m: 'dark', b: 'legL', p: [-0.08, 0.03, -0.03], s: [0.08, 0.06, 0.16] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.08, 0.26, 0.03], s: [0.065, 0.46, 0.065] },
      { g: 'box', m: 'dark', b: 'legR', p: [0.08, 0.03, -0.03], s: [0.08, 0.06, 0.16] },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.14, 0.8, 0], s: [0.04, 0.1, 0.04], r: [0, 0, 40], t: 1 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.15, 0.79, 0], s: [0.04, 0.1, 0.04], r: [0, 0, -40], t: 1 },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.05, 1.0, -0.02], s: [0.025, 0.09, 0.025], r: [-10, 0, 25], t: 2 },
      { g: 'cone', m: 'bone', b: 'head', p: [0.05, 1.0, -0.02], s: [0.025, 0.09, 0.025], r: [-10, 0, -25], t: 2 },
      { g: 'cone', m: 'bone', b: 'body', p: [0, 0.78, 0.12], s: [0.05, 0.26, 0.05], r: [35, 0, 0], t: 3 },
      { g: 'box', m: 'glow', b: 'body', p: [0, 0.7, -0.1], s: [0.02, 0.16, 0.02], t: 4 },
      { g: 'box', m: 'glow', b: 'body', p: [-0.06, 0.64, -0.09], s: [0.02, 0.1, 0.02], r: [0, 0, 30], t: 4 },
    ],
  },

  // Tyrant (boss): upright and regal - crowned helm, bone pauldrons, a burning heart in the armoured chest, a talon
  // blade on one arm, a fist on the other, a cape of plates behind
  tyrant: {
    footprint: 0.35,
    gait: 'biped',
    // [C104] Warden model (ground plate cut away; the cape = tail bone, the bone sword in the right hand = armR, the
    // pauldrons sit on the body so they stay on in the 170 deg wind-up; no jaw bone); footprint = 7.6 / 22
    model: { file: 'warden', footprint: 0.345 },
    bones: {
      body: { at: [0, 0.48, 0.02], parent: 'root' },
      head: { at: [0, 0.84, -0.04], parent: 'body' },
      jaw: { at: [0, 0.82, -0.08], parent: 'head' },
      tail: { at: [0, 0.6, 0.14], parent: 'body' },
      armL: { at: [-0.22, 0.78, 0], parent: 'body' },
      armR: { at: [0.22, 0.78, 0], parent: 'body' },
      legL: { at: [-0.1, 0.46, 0.02], parent: 'root' },
      legR: { at: [0.1, 0.46, 0.02], parent: 'root' },
    },
    anim: {
      stepShare: 0.3, legSwing: 16, armSwing: 8, bob: 0.012, sway: 2, lean: 3, tailSway: 4,
      human: { twist: 4, headYaw: 0.7, matchStride: true },   // [C119]
      windup: { body: 16, head: 18, jaw: -25, armL: [170, -25], armR: [170, 25], tail: -10 },
      attack: { body: -24, head: -12, jaw: -15, armL: [60, 0], armR: [60, 0], tail: 15 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.68, 0], s: [0.42, 0.3, 0.28] },
      { g: 'ball', m: 'dark', b: 'body', p: [0, 0.54, 0.01], s: [0.28, 0.18, 0.22] },
      { g: 'box', m: 'dark', b: 'body', p: [0, 0.47, 0.02], s: [0.26, 0.08, 0.18] },
      { g: 'box', m: 'bone', b: 'body', p: [0, 0.7, -0.12], s: [0.3, 0.18, 0.04], r: [-8, 0, 0] },
      { g: 'ball', m: 'glow', b: 'body', p: [0, 0.69, -0.145], s: [0.07, 0.07, 0.03], f: 'g' },
      { g: 'ball', m: 'bone', b: 'body', p: [-0.22, 0.8, 0], s: [0.18, 0.12, 0.18] },
      { g: 'ball', m: 'bone', b: 'body', p: [0.22, 0.8, 0], s: [0.18, 0.12, 0.18] },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.27, 0.88, 0], s: [0.04, 0.12, 0.04], r: [0, 0, 25] },
      { g: 'cone', m: 'bone', b: 'body', p: [0.27, 0.88, 0], s: [0.04, 0.12, 0.04], r: [0, 0, -25] },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.08, 0.8, 0.15], s: [0.05, 0.22, 0.05], r: [25, 0, 10], f: 'd' },
      { g: 'cone', m: 'bone', b: 'body', p: [0.08, 0.8, 0.15], s: [0.05, 0.22, 0.05], r: [25, 0, -10], f: 'd' },
      { g: 'cone', m: 'bone', b: 'body', p: [0, 0.84, 0.16], s: [0.05, 0.26, 0.05], r: [20, 0, 0] },
      { g: 'box', m: 'dark', b: 'tail', p: [0, 0.4, 0.17], s: [0.3, 0.4, 0.03], r: [12, 0, 0] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.88, -0.03], s: [0.14, 0.13, 0.15] },
      { g: 'box', m: 'bone', b: 'head', p: [0, 0.87, -0.1], s: [0.1, 0.08, 0.03] },
      { g: 'box', m: 'glow', b: 'head', p: [-0.03, 0.885, -0.117], s: [0.03, 0.012, 0.01] },
      { g: 'box', m: 'glow', b: 'head', p: [0.03, 0.885, -0.117], s: [0.03, 0.012, 0.01] },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.06, 0.96, -0.02], s: [0.025, 0.1, 0.025], r: [-10, 0, 20] },
      { g: 'cone', m: 'bone', b: 'head', p: [0.06, 0.96, -0.02], s: [0.025, 0.1, 0.025], r: [-10, 0, -20] },
      { g: 'cone', m: 'bone', b: 'head', p: [0, 0.985, -0.03], s: [0.025, 0.12, 0.025] },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.1, 0.93, 0], s: [0.02, 0.08, 0.02], r: [0, 0, 45], f: 'd' },
      { g: 'cone', m: 'bone', b: 'head', p: [0.1, 0.93, 0], s: [0.02, 0.08, 0.02], r: [0, 0, -45], f: 'd' },
      { g: 'box', m: 'dark', b: 'jaw', p: [0, 0.82, -0.085], s: [0.08, 0.03, 0.06] },
      { g: 'cyl', m: 'skin', b: 'armL', p: [-0.25, 0.66, 0], s: [0.09, 0.24, 0.09], r: [0, 0, -6] },
      { g: 'cyl', m: 'bone', b: 'armL', p: [-0.26, 0.45, -0.02], s: [0.1, 0.2, 0.1] },
      { g: 'cone', m: 'claw', b: 'armL', p: [-0.26, 0.26, -0.05], s: [0.05, 0.22, 0.05], r: [180, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'armR', p: [0.25, 0.66, 0], s: [0.09, 0.24, 0.09], r: [0, 0, 6] },
      { g: 'cyl', m: 'bone', b: 'armR', p: [0.26, 0.46, -0.02], s: [0.1, 0.18, 0.1] },
      { g: 'ball', m: 'dark', b: 'armR', p: [0.26, 0.34, -0.02], s: [0.11, 0.1, 0.11] },
      { g: 'cone', m: 'claw', b: 'armR', p: [0.26, 0.3, -0.09], s: [0.03, 0.07, 0.03], r: [110, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.1, 0.33, 0.02], s: [0.11, 0.26, 0.11] },
      { g: 'cyl', m: 'bone', b: 'legL', p: [-0.1, 0.14, 0], s: [0.1, 0.18, 0.1] },
      { g: 'box', m: 'dark', b: 'legL', p: [-0.1, 0.03, -0.04], s: [0.11, 0.06, 0.18] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.1, 0.33, 0.02], s: [0.11, 0.26, 0.11] },
      { g: 'cyl', m: 'bone', b: 'legR', p: [0.1, 0.14, 0], s: [0.1, 0.18, 0.1] },
      { g: 'box', m: 'dark', b: 'legR', p: [0.1, 0.03, -0.04], s: [0.11, 0.06, 0.18] },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.04, 0.97, 0.04], s: [0.02, 0.1, 0.02], r: [30, 0, 15], t: 2 },
      { g: 'cone', m: 'bone', b: 'head', p: [0.04, 0.97, 0.04], s: [0.02, 0.1, 0.02], r: [30, 0, -15], t: 2 },
      { g: 'box', m: 'glow', b: 'body', p: [-0.1, 0.62, -0.13], s: [0.02, 0.12, 0.01], r: [0, 0, 20], t: 4 },
      { g: 'box', m: 'glow', b: 'body', p: [0.1, 0.62, -0.13], s: [0.02, 0.12, 0.01], r: [0, 0, -20], t: 4 },
    ],
  },

  // [C104] Overseer (boss of wave 20): tall and gaunt, a spiked crown, long arms ending in chains with hooks. The wind-up
  // throws the right chain up and back, the strike whips it down in front (reach 18 m, narrow arc). The model has no
  // jaw or tail bone; footprint = 6.4 / 24. Bones below = the model's pivots (build_monster.py FAMILIES['overseer']).
  overseer: {
    footprint: 0.27,
    gait: 'biped',
    model: { file: 'overseer', footprint: 0.267 },
    bones: {
      body: { at: [0, 0.5, 0.015], parent: 'root' },
      head: { at: [0, 0.8, 0.025], parent: 'body' },
      armL: { at: [-0.11, 0.71, 0.045], parent: 'body' },
      armR: { at: [0.11, 0.71, 0.045], parent: 'body' },
      legL: { at: [-0.065, 0.48, 0.015], parent: 'root' },
      legR: { at: [0.065, 0.48, 0.015], parent: 'root' },
    },
    anim: {
      stepShare: 0.32, legSwing: 18, armSwing: 10, bob: 0.012, sway: 2, lean: 3, tailSway: 0,
      human: { twist: 5, headYaw: 0.7, matchStride: true },   // [C119]
      windup: { body: 10, head: 10, armL: [-20, -10], armR: [150, 30] },
      attack: { body: -15, head: -5, armL: [10, 0], armR: [40, -10] },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.66, 0.025], s: [0.22, 0.24, 0.14] },
      { g: 'cone', m: 'dark', b: 'body', p: [0, 0.52, 0.025], s: [0.14, 0.14, 0.11], r: [180, 0, 0] },
      { g: 'ball', m: 'glow', b: 'body', p: [0, 0.66, -0.05], s: [0.04, 0.04, 0.02], f: 'g' },
      { g: 'ball', m: 'dark', b: 'body', p: [-0.12, 0.76, 0.045], s: [0.08, 0.06, 0.08] },
      { g: 'ball', m: 'dark', b: 'body', p: [0.12, 0.76, 0.045], s: [0.08, 0.06, 0.08] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.86, 0.025], s: [0.09, 0.12, 0.1] },
      { g: 'box', m: 'glow', b: 'head', p: [-0.018, 0.885, -0.025], s: [0.02, 0.01, 0.01] },
      { g: 'box', m: 'glow', b: 'head', p: [0.018, 0.885, -0.025], s: [0.02, 0.01, 0.01] },
      { g: 'cone', m: 'bone', b: 'head', p: [0, 0.96, 0.025], s: [0.025, 0.1, 0.025] },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.04, 0.94, 0.025], s: [0.02, 0.08, 0.02], r: [0, 0, 30], f: 'd' },
      { g: 'cone', m: 'bone', b: 'head', p: [0.04, 0.94, 0.025], s: [0.02, 0.08, 0.02], r: [0, 0, -30], f: 'd' },
      { g: 'cyl', m: 'skin', b: 'armL', p: [-0.15, 0.56, 0.035], s: [0.045, 0.3, 0.045], r: [0, 0, -6] },
      { g: 'cyl', m: 'claw', b: 'armL', p: [-0.17, 0.33, 0.035], s: [0.02, 0.18, 0.02] },
      { g: 'cone', m: 'claw', b: 'armL', p: [-0.17, 0.22, 0.035], s: [0.04, 0.06, 0.04], r: [180, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'armR', p: [0.15, 0.56, 0.035], s: [0.045, 0.3, 0.045], r: [0, 0, 6] },
      { g: 'cyl', m: 'claw', b: 'armR', p: [0.17, 0.33, 0.035], s: [0.02, 0.18, 0.02] },
      { g: 'cone', m: 'claw', b: 'armR', p: [0.17, 0.22, 0.035], s: [0.04, 0.06, 0.04], r: [180, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.065, 0.26, 0.015], s: [0.05, 0.46, 0.05] },
      { g: 'box', m: 'bone', b: 'legL', p: [-0.065, 0.02, -0.015], s: [0.06, 0.04, 0.12] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.065, 0.26, 0.015], s: [0.05, 0.46, 0.05] },
      { g: 'box', m: 'bone', b: 'legR', p: [0.065, 0.02, -0.015], s: [0.06, 0.04, 0.12] },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.13, 0.81, 0.045], s: [0.03, 0.08, 0.03], r: [0, 0, 30], t: 1 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.13, 0.81, 0.045], s: [0.03, 0.08, 0.03], r: [0, 0, -30], t: 1 },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.05, 0.98, 0.035], s: [0.02, 0.08, 0.02], r: [-10, 0, 25], t: 2 },
      { g: 'cone', m: 'bone', b: 'head', p: [0.05, 0.98, 0.035], s: [0.02, 0.08, 0.02], r: [-10, 0, -25], t: 2 },
      { g: 'cone', m: 'bone', b: 'body', p: [0, 0.74, 0.115], s: [0.04, 0.14, 0.04], r: [35, 0, 0], t: 3 },
      { g: 'box', m: 'glow', b: 'body', p: [0, 0.58, -0.045], s: [0.015, 0.1, 0.01], t: 4 },
    ],
  },

  // [C104] Colossus (boss of wave 30): a centaur - a round spiked belly on four legs, a horned upper body with a hammer
  // in the right hand and a short tail. The wind-up lifts the hammer high over the head, the strike brings it down in
  // front (area blow, 180 deg arc). The model has no jaw bone; footprint = 8.6 / 21. Bones below = the model's pivots
  // (build_monster.py FAMILIES['colossus']).
  colossus: {
    footprint: 0.41,
    gait: 'animal',   // [C119] was 'quad'
    model: { file: 'colossus', footprint: 0.41 },
    bones: {
      body: { at: [0, 0.4, 0], parent: 'root' },
      head: { at: [0, 0.82, -0.1], parent: 'body' },
      tail: { at: [0, 0.4, 0.5], parent: 'body' },
      armL: { at: [-0.21, 0.76, -0.11], parent: 'body' },
      armR: { at: [0.21, 0.76, -0.11], parent: 'body' },
      legL: { at: [-0.3, 0.26, -0.17], parent: 'root' },
      legR: { at: [0.3, 0.26, -0.17], parent: 'root' },
      legBL: { at: [-0.26, 0.22, 0.25], parent: 'root' },
      legBR: { at: [0.23, 0.22, 0.24], parent: 'root' },
    },
    anim: {
      stepShare: 0.3, legSwing: 14, armSwing: 6, bob: 0.015, sway: 3, lean: 2, tailSway: 6,
      // [C119] reference 30_colossus_chatgpt.png: an upright orc-like torso on four short, thick elephant legs under
      // a huge belly -> a heavy elephant walk: short steps, long ground contact, nearly straight legs (small fold),
      // a rolling belly, the upright torso swings its arms. Re-check on the gait review once the new mesh is built.
      animal: {
        stride: [0.36, 0.36, 0.36], duty: [0.72, 0.72, 0.72], lift: [0.04, 0.04, 0.04], gaitAt: null,
        fold: [-10, -8], toe: [0.04, 0.03], bob: 0.01, roll: 2, yaw: 2, pitch: 0, headNod: 2, headYaw: 0.5,
        tailYaw: 10, tailLift: 0, armSwing: 8,
      },
      windup: { body: 10, head: 10, armL: [40, -20], armR: [160, 15], tail: -10 },
      attack: { body: -18, head: -10, armL: [20, 0], armR: [50, 0], tail: 15 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.4, 0.08], s: [0.7, 0.42, 0.72] },
      { g: 'ball', m: 'dark', b: 'body', p: [0, 0.68, -0.1], s: [0.4, 0.3, 0.3] },
      { g: 'ball', m: 'glow', b: 'body', p: [0, 0.7, -0.25], s: [0.05, 0.05, 0.03], f: 'g' },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.3, 0.5, 0.1], s: [0.04, 0.1, 0.04], r: [0, 0, 70], f: 'd' },
      { g: 'cone', m: 'bone', b: 'body', p: [0.3, 0.5, 0.1], s: [0.04, 0.1, 0.04], r: [0, 0, -70], f: 'd' },
      { g: 'cone', m: 'bone', b: 'body', p: [0, 0.6, 0.3], s: [0.04, 0.1, 0.04], r: [40, 0, 0], f: 'd' },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.87, -0.15], s: [0.16, 0.14, 0.16] },
      { g: 'box', m: 'glow', b: 'head', p: [-0.03, 0.87, -0.235], s: [0.03, 0.012, 0.01] },
      { g: 'box', m: 'glow', b: 'head', p: [0.03, 0.87, -0.235], s: [0.03, 0.012, 0.01] },
      { g: 'cone', m: 'bone', b: 'head', p: [-0.08, 0.95, -0.12], s: [0.03, 0.12, 0.03], r: [-10, 0, 35] },
      { g: 'cone', m: 'bone', b: 'head', p: [0.08, 0.95, -0.12], s: [0.03, 0.12, 0.03], r: [-10, 0, -35] },
      { g: 'cone', m: 'skin', b: 'tail', p: [0, 0.42, 0.62], s: [0.06, 0.24, 0.06], r: [70, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'armL', p: [-0.28, 0.66, -0.15], s: [0.09, 0.22, 0.09], r: [0, 0, -15] },
      { g: 'cone', m: 'claw', b: 'armL', p: [-0.33, 0.53, -0.18], s: [0.06, 0.1, 0.06], r: [180, 0, 0] },
      { g: 'cyl', m: 'skin', b: 'armR', p: [0.28, 0.66, -0.15], s: [0.09, 0.22, 0.09], r: [0, 0, 15] },
      { g: 'cyl', m: 'dark', b: 'armR', p: [0.32, 0.62, -0.22], s: [0.025, 0.3, 0.025], r: [-60, 0, 0] },
      { g: 'box', m: 'claw', b: 'armR', p: [0.32, 0.55, -0.36], s: [0.16, 0.12, 0.12] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.3, 0.14, -0.17], s: [0.1, 0.24, 0.1] },
      { g: 'box', m: 'bone', b: 'legL', p: [-0.3, 0.02, -0.19], s: [0.12, 0.04, 0.14] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.3, 0.14, -0.17], s: [0.1, 0.24, 0.1] },
      { g: 'box', m: 'bone', b: 'legR', p: [0.3, 0.02, -0.19], s: [0.12, 0.04, 0.14] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.26, 0.12, 0.25], s: [0.1, 0.22, 0.1] },
      { g: 'box', m: 'bone', b: 'legBL', p: [-0.26, 0.02, 0.23], s: [0.12, 0.04, 0.14] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.23, 0.12, 0.24], s: [0.1, 0.22, 0.1] },
      { g: 'box', m: 'bone', b: 'legBR', p: [0.23, 0.02, 0.22], s: [0.12, 0.04, 0.14] },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.2, 0.8, -0.08], s: [0.04, 0.1, 0.04], r: [0, 0, 30], t: 1 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.2, 0.8, -0.08], s: [0.04, 0.1, 0.04], r: [0, 0, -30], t: 1 },
      { g: 'cone', m: 'bone', b: 'head', p: [0, 0.98, -0.14], s: [0.03, 0.1, 0.03], t: 2 },
      { g: 'cone', m: 'bone', b: 'body', p: [-0.15, 0.6, 0.3], s: [0.05, 0.14, 0.05], r: [30, 0, 20], t: 3 },
      { g: 'cone', m: 'bone', b: 'body', p: [0.15, 0.6, 0.3], s: [0.05, 0.14, 0.05], r: [30, 0, -20], t: 3 },
      { g: 'ball', m: 'glow', b: 'body', p: [-0.2, 0.42, -0.2], s: [0.05, 0.05, 0.04], t: 4 },
      { g: 'ball', m: 'glow', b: 'body', p: [0.2, 0.42, -0.2], s: [0.05, 0.05, 0.04], t: 4 },
    ],
  },

  // ==================================================================================================================
  // [C111] Monster Hunter giants (data/hunter.json monsters.<id>.view.family = the type id). Models from the TripoSR
  // shapes (blender/monsters/hunter_families.py, docs/monster-concepts/hunter/triposr/README.md). Many legs on the 10
  // bones: the legs of a side are grouped into two leg bones (legL / legBL, legR / legBR), gait 'quad' = an alternating
  // insect walk. bones = the model's pivots (models/monsters/<id>.json bones), windup / attack = the build's
  // review_poses (the same poses as blender/monsters/review/<id>_pose_*.png). attack.jaw is open: BITE_HOLD chews by
  // swinging the attack pose (C109), so every Hunter jaw opens over the knocked-down mech. model.footprint = type
  // radius / height (data/hunter.json; the flat skimmer / cragback / hive got a radius ~0.8 x their drawn half-width,
  // user 2026-12-13). anim.leap = the pose in a leap (MonstersView: weight by the flight share, DEFENSE_VIEW.leapInShare
  // / leapOutShare), anim.flap = the drone's wing beat. parts = a crude fallback from the model's part boxes
  // (models/monsters/<id>.json parts; drawn only until the GLB loads). Regenerate all of it after a rebuild:
  // blender/monsters/hunter_wiring.py (docs/notes/c111-hunter-models-1.md).
  // ==================================================================================================================
  // Scythe: the two scythe arms = armL / armR (raised high in the wind-up, slashing down in the attack)
  scythe: {
    footprint: 0.371,
    gait: 'quad',
    model: { file: 'scythe', footprint: 0.371 },
    bones: {
      body: { at: [0, 0.66, 0.15], parent: 'root' },
      head: { at: [0, 0.8, -0.24], parent: 'body' },
      jaw: { at: [0, 0.82, -0.47], parent: 'head' },
      armL: { at: [-0.13, 0.69, -0.29], parent: 'body' },
      armR: { at: [0.13, 0.69, -0.29], parent: 'body' },
      legL: { at: [-0.17, 0.58, 0.13], parent: 'root' },
      legR: { at: [0.17, 0.58, 0.13], parent: 'root' },
      legBL: { at: [-0.17, 0.57, 0.4], parent: 'root' },
      legBR: { at: [0.17, 0.57, 0.4], parent: 'root' },
    },
    anim: {
      stepShare: 0.26, legSwing: 16, armSwing: 10, bob: 0.01, sway: 2, lean: 4, tailSway: 0,
      windup: { body: 12, head: 18, jaw: -35, armL: [100, -10], armR: [100, 10] },
      attack: { body: -10, head: -18, jaw: -45, armL: [35, 0], armR: [35, 0] },
      leap: { head: 10, jaw: -30, armL: [60, 0], armR: [60, 0], legL: 30, legR: 30, legBL: -30, legBR: -30 },
      death: { body: -6, head: -26, jaw: -50, armL: [-30, 25], armR: [-30, -25], legL: [18, -32], legR: [18, 32], legBL: [-14, -32], legBR: [-14, 32] },
      deathFall: { roll: 24, pitch: 6, sink: 0.12 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.74, 0.24], s: [0.44, 0.47, 1.24] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.85, -0.38], s: [0.24, 0.29, 0.5] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [0, 0.76, -0.54], s: [0.21, 0.21, 0.24] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.22, 0.38, -0.48], s: [0.32, 0.74, 0.47] },
      { g: 'ball', m: 'skin', b: 'armR', p: [0.22, 0.38, -0.48], s: [0.32, 0.74, 0.47] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.26, 0.33, 0.1], s: [0.39, 0.64, 0.71] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.26, 0.33, 0.1], s: [0.39, 0.64, 0.71] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.29, 0.33, 0.4], s: [0.45, 0.65, 0.69] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.29, 0.33, 0.4], s: [0.45, 0.65, 0.69] },
      { g: 'ball', m: 'glow', b: 'head', p: [0, 0.87, -0.54], s: [0.15, 0.15, 0.14], f: 'g' },
    ],
  },

  // Twinmaw: head A = head + jaw; head B (left neck) = armL (neck + head) + armR (its jaw, parent armL); armSwing 0.
  // C112 (each head holds a mech) builds on it.
  twinmaw: {
    footprint: 0.375,
    gait: 'quad',
    model: { file: 'twinmaw', footprint: 0.375 },
    bones: {
      body: { at: [0.03, 0.42, 0.02], parent: 'root' },
      head: { at: [0.03, 0.68, -0.35], parent: 'body' },
      jaw: { at: [-0.01, 0.86, -0.55], parent: 'head' },
      tail: { at: [0.03, 0.48, 0.47], parent: 'body' },
      armL: { at: [-0.12, 0.68, -0.27], parent: 'body' },
      armR: { at: [-0.34, 0.88, -0.28], parent: 'armL' },
      legL: { at: [-0.14, 0.4, -0.2], parent: 'root' },
      legR: { at: [0.2, 0.4, -0.3], parent: 'root' },
      legBL: { at: [-0.22, 0.38, 0.24], parent: 'root' },
      legBR: { at: [0.28, 0.4, 0.13], parent: 'root' },
    },
    anim: {
      stepShare: 0.28, legSwing: 20, armSwing: 0, bob: 0.012, sway: 3, lean: 3, tailSway: 8,
      windup: { body: 10, head: 22, jaw: -30, tail: 15, armL: [20, -15], armR: [0, 35] },
      attack: { body: -12, head: -30, jaw: -40, tail: -8, armL: [-25, 15], armR: [0, 45] },
      leap: { head: 10, jaw: -30, tail: 15, armL: [10, 0], armR: [0, 30], legL: 35, legR: 35, legBL: -30, legBR: -30 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0.03, 0.51, 0.13], s: [0.75, 0.51, 1.12] },
      { g: 'ball', m: 'skin', b: 'head', p: [0.03, 0.82, -0.46], s: [0.26, 0.36, 0.38] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [0, 0.83, -0.55], s: [0.2, 0.18, 0.22] },
      { g: 'ball', m: 'skin', b: 'tail', p: [-0.11, 0.5, 0.57], s: [0.49, 0.24, 0.33] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.2, 0.78, -0.28], s: [0.4, 0.35, 0.16] },
      { g: 'ball', m: 'skin', b: 'armR', p: [-0.35, 0.86, -0.29], s: [0.1, 0.11, 0.14] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.22, 0.22, -0.27], s: [0.26, 0.43, 0.3] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.23, 0.24, -0.38], s: [0.22, 0.44, 0.29] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.22, 0.25, 0.26], s: [0.36, 0.45, 0.59] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.34, 0.21, 0.21], s: [0.32, 0.43, 0.65] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.02, 0.9, -0.5], s: [0.21, 0.16, 0.24], f: 'g' },
      { g: 'ball', m: 'glow', b: 'body', p: [-0.04, 0.61, -0.33], s: [0.16, 0.18, 0.14], f: 'g' },
    ],
  },

  // Skimmer: a flat ray; head = the upper front lip, jaw = the lower lip (the mouth gapes in the wind-up), tail
  skimmer: {
    footprint: 0.794,
    gait: 'quad',
    model: { file: 'skimmer', footprint: 0.794 },
    bones: {
      body: { at: [0.02, 0.35, 0.05], parent: 'root' },
      head: { at: [0.02, 0.5, -0.5], parent: 'body' },
      jaw: { at: [0.02, 0.42, -0.6], parent: 'head' },
      tail: { at: [-0.06, 0.68, 0.28], parent: 'body' },
      legL: { at: [-0.39, 0.3, -0.62], parent: 'root' },
      legR: { at: [0.41, 0.3, -0.65], parent: 'root' },
      legBL: { at: [-0.4, 0.3, 0.79], parent: 'root' },
      legBR: { at: [0.49, 0.3, 0.78], parent: 'root' },
    },
    anim: {
      stepShare: 0.24, legSwing: 18, armSwing: 0, bob: 0.008, sway: 2, lean: 2, tailSway: 10,
      windup: { body: 8, head: 8, jaw: -28, tail: 25 },
      attack: { body: -8, head: -6, jaw: -40, tail: -15 },
      leap: { head: 6, jaw: -20, tail: 20, legL: 20, legR: 20, legBL: -20, legBR: -20 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [-0.04, 0.49, 0.22], s: [1.98, 0.62, 1.84] },
      { g: 'ball', m: 'skin', b: 'head', p: [-0.03, 0.56, -0.62], s: [1.77, 0.24, 0.72] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [-0.06, 0.38, -0.56], s: [1.8, 0.25, 0.84] },
      { g: 'ball', m: 'skin', b: 'tail', p: [-0.12, 0.82, 0.66], s: [0.34, 0.35, 0.94] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.44, 0.18, -0.62], s: [0.74, 0.35, 0.42] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.34, 0.22, -0.6], s: [0.66, 0.42, 0.53] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.45, 0.2, 0.69], s: [0.78, 0.42, 0.69] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.52, 0.22, 0.7], s: [0.56, 0.39, 0.75] },
      { g: 'ball', m: 'glow', b: 'jaw', p: [0.02, 0.39, -0.72], s: [0.39, 0.18, 0.39], f: 'g' },
    ],
  },

  // Cragback: a rock shell with crystals on top; head / jaw = the front lump with the mouth, no tail
  cragback: {
    footprint: 0.705,
    gait: 'quad',
    model: { file: 'cragback', footprint: 0.705 },
    bones: {
      body: { at: [0, 0.3, 0], parent: 'root' },
      head: { at: [-0.05, 0.3, -0.49], parent: 'body' },
      jaw: { at: [-0.05, 0.2, -0.57], parent: 'head' },
      legL: { at: [-0.65, 0.18, -0.45], parent: 'root' },
      legR: { at: [0.59, 0.18, -0.39], parent: 'root' },
      legBL: { at: [-0.67, 0.18, 0.32], parent: 'root' },
      legBR: { at: [0.65, 0.18, 0.3], parent: 'root' },
    },
    anim: {
      stepShare: 0.22, legSwing: 16, armSwing: 0, bob: 0.01, sway: 3, lean: 2, tailSway: 0,
      windup: { body: 6, head: 10, jaw: -35 },
      attack: { body: -6, head: -10, jaw: -45 },
      leap: { head: 10, jaw: -30, legL: 25, legR: 25, legBL: -25, legBR: -25 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [-0.03, 0.53, -0.08], s: [1.75, 0.97, 1.68] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.23, -0.67], s: [0.7, 0.36, 0.42] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [-0.12, 0.15, -0.68], s: [0.44, 0.13, 0.3] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.68, 0.12, -0.46], s: [0.42, 0.18, 0.57] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.62, 0.12, -0.37], s: [0.41, 0.19, 0.64] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.71, 0.1, 0.31], s: [0.38, 0.17, 0.61] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.55, 0.09, 0.3], s: [0.61, 0.2, 0.37] },
      { g: 'ball', m: 'glow', b: 'body', p: [0, 0.93, 0.05], s: [0.35, 0.14, 0.35], f: 'g' },
    ],
  },

  // Hive: a round comb body on spider legs; head = the comb face in front, jaw = the mandibles below it
  hive: {
    footprint: 0.65,
    gait: 'quad',
    model: { file: 'hive', footprint: 0.65 },
    bones: {
      body: { at: [0, 0.45, 0.04], parent: 'root' },
      head: { at: [0, 0.5, -0.26], parent: 'body' },
      jaw: { at: [0, 0.32, -0.29], parent: 'head' },
      legL: { at: [-0.39, 0.42, -0.2], parent: 'root' },
      legR: { at: [0.34, 0.42, -0.3], parent: 'root' },
      legBL: { at: [-0.25, 0.42, 0.33], parent: 'root' },
      legBR: { at: [0.42, 0.42, 0.11], parent: 'root' },
    },
    anim: {
      stepShare: 0.22, legSwing: 16, armSwing: 0, bob: 0.008, sway: 2, lean: 2, tailSway: 0,
      windup: { body: 10, head: 8, jaw: -30 },
      attack: { body: -10, head: -12, jaw: -40 },
      leap: { head: 8, jaw: -30, legL: 30, legR: 30, legBL: -30, legBR: -30 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [-0.1, 0.52, -0.11], s: [1.44, 0.96, 1.38] },
      { g: 'ball', m: 'skin', b: 'head', p: [0.02, 0.56, -0.39], s: [0.66, 0.52, 0.33] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [0.05, 0.25, -0.39], s: [0.69, 0.33, 0.34] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.59, 0.42, -0.39], s: [0.9, 0.8, 0.76] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.51, 0.19, -0.54], s: [0.52, 0.37, 0.35] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.48, 0.26, 0.5], s: [0.73, 0.43, 0.71] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.57, 0.21, 0.16], s: [0.47, 0.4, 0.57] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.02, 0.53, -0.39], s: [0.53, 0.25, 0.26], f: 'g' },
    ],
  },

  // Hive drone (no type in data/hunter.json yet: C113 makes the hive's swarm): wings = armL / armR (roll), abdomen =
  // tail (sting), legs parented to the body (it flies). footprint = the model's half-width (wings), no type radius.
  hive_drone: {
    footprint: 0.935,
    gait: 'quad',
    model: { file: 'hive_drone', footprint: 0.935 },
    bones: {
      body: { at: [0, 0.45, -0.05], parent: 'root' },
      head: { at: [0.05, 0.42, -0.37], parent: 'body' },
      jaw: { at: [0.06, 0.28, -0.57], parent: 'head' },
      tail: { at: [0, 0.45, 0.2], parent: 'body' },
      armL: { at: [-0.15, 0.52, 0], parent: 'body' },
      armR: { at: [0.17, 0.55, 0], parent: 'body' },
      legL: { at: [-0.13, 0.38, -0.23], parent: 'body' },
      legR: { at: [0.25, 0.38, -0.25], parent: 'body' },
      legBL: { at: [-0.1, 0.4, 0.37], parent: 'body' },
      legBR: { at: [0.15, 0.4, 0.27], parent: 'body' },
    },
    anim: {
      stepShare: 0.24, legSwing: 18, armSwing: 0, bob: 0.02, sway: 4, lean: 6, tailSway: 8,
      windup: { body: 15, head: 10, jaw: -30, tail: -30, armL: [0, -35], armR: [0, 35] },
      attack: { body: -25, head: -10, jaw: -40, tail: 40, armL: [0, 20], armR: [0, -20] },
      flap: { deg: 30, hz: 8 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0.03, 0.47, -0.12], s: [0.5, 0.39, 0.78] },
      { g: 'ball', m: 'skin', b: 'head', p: [0.06, 0.39, -0.54], s: [0.26, 0.35, 0.36] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [0.07, 0.16, -0.6], s: [0.22, 0.33, 0.24] },
      { g: 'ball', m: 'skin', b: 'tail', p: [-0.06, 0.49, 0.42], s: [0.33, 0.43, 0.53] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.44, 0.5, 0.14], s: [0.93, 0.54, 0.56] },
      { g: 'ball', m: 'skin', b: 'armR', p: [0.46, 0.71, 0], s: [1.01, 0.58, 0.46] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.22, 0.31, -0.26], s: [0.27, 0.52, 0.36] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.33, 0.25, -0.22], s: [0.31, 0.43, 0.16] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.13, 0.39, 0.47], s: [0.2, 0.32, 0.44] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.15, 0.24, 0.32], s: [0.14, 0.45, 0.39] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.06, 0.39, -0.54], s: [0.21, 0.28, 0.29], f: 'g' },
    ],
  },

  // Beakmaw: a round body with one big eye; head / jaw = the upper / lower beak, armL / armR = the face tentacles
  beakmaw: {
    footprint: 0.357,
    gait: 'quad',
    model: { file: 'beakmaw', footprint: 0.357 },
    bones: {
      body: { at: [0, 0.5, 0], parent: 'root' },
      head: { at: [0.02, 0.62, -0.26], parent: 'body' },
      jaw: { at: [0.03, 0.54, -0.34], parent: 'head' },
      armL: { at: [-0.11, 0.58, -0.28], parent: 'body' },
      armR: { at: [0.13, 0.58, -0.28], parent: 'body' },
      legL: { at: [-0.26, 0.36, -0.24], parent: 'root' },
      legR: { at: [0.25, 0.36, -0.26], parent: 'root' },
      legBL: { at: [-0.27, 0.42, 0.26], parent: 'root' },
      legBR: { at: [0.25, 0.42, 0.12], parent: 'root' },
    },
    anim: {
      stepShare: 0.24, legSwing: 18, armSwing: 10, bob: 0.012, sway: 3, lean: 2, tailSway: 0,
      windup: { body: 10, head: 15, jaw: -35, armL: [35, -15], armR: [35, 15] },
      attack: { body: -10, head: -15, jaw: -45, armL: [-30, 10], armR: [-30, -10] },
      leap: { head: 10, jaw: -30, armL: [-40, 0], armR: [-40, 0], legL: 35, legR: 35, legBL: -30, legBR: -30 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [-0.01, 0.65, 0.01], s: [0.67, 0.71, 0.79] },
      { g: 'cone', m: 'claw', b: 'head', p: [0.03, 0.6, -0.42], s: [0.12, 0.2, 0.12], r: [-120, 0, 0] },
      { g: 'cone', m: 'claw', b: 'jaw', p: [0.03, 0.52, -0.42], s: [0.09, 0.12, 0.09], r: [-100, 0, 0] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.17, 0.53, -0.38], s: [0.39, 0.36, 0.27] },
      { g: 'ball', m: 'skin', b: 'armR', p: [0.19, 0.58, -0.34], s: [0.29, 0.35, 0.26] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.28, 0.19, -0.3], s: [0.1, 0.34, 0.26] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.28, 0.2, -0.33], s: [0.1, 0.35, 0.28] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.32, 0.26, 0.29], s: [0.39, 0.53, 0.37] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.31, 0.25, 0.15], s: [0.3, 0.5, 0.22] },
      { g: 'ball', m: 'glow', b: 'head', p: [0.03, 0.75, -0.42], s: [0.15, 0.15, 0.1], f: 'g' },
    ],
  },

  // Sailback: the glowing sail = armL (tilts back in the wind-up, snaps forward in the attack; no armR), curled tail
  sailback: {
    footprint: 0.358,
    gait: 'quad',
    model: { file: 'sailback', footprint: 0.358 },
    bones: {
      body: { at: [0.01, 0.42, 0.05], parent: 'root' },
      head: { at: [-0.06, 0.52, -0.22], parent: 'body' },
      jaw: { at: [-0.09, 0.48, -0.3], parent: 'head' },
      tail: { at: [0.03, 0.36, 0.34], parent: 'body' },
      armL: { at: [-0.01, 0.62, 0], parent: 'body' },
      legL: { at: [-0.04, 0.37, -0.32], parent: 'root' },
      legR: { at: [0.2, 0.36, -0.16], parent: 'root' },
      legBL: { at: [-0.18, 0.35, 0.2], parent: 'root' },
      legBR: { at: [0.19, 0.35, 0.16], parent: 'root' },
    },
    anim: {
      stepShare: 0.26, legSwing: 16, armSwing: 0, bob: 0.01, sway: 2, lean: 3, tailSway: 10,
      windup: { body: 10, head: 15, jaw: -35, tail: 20, armL: -18 },
      attack: { body: -10, head: -18, jaw: -45, tail: -10, armL: 15 },
      leap: { head: 10, jaw: -30, tail: 15, armL: -15, legL: 35, legR: 35, legBL: -30, legBR: -30 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0.02, 0.51, 0.04], s: [0.49, 0.57, 0.72] },
      { g: 'ball', m: 'skin', b: 'head', p: [-0.08, 0.57, -0.32], s: [0.17, 0.23, 0.37] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [-0.09, 0.46, -0.36], s: [0.15, 0.11, 0.23] },
      { g: 'ball', m: 'skin', b: 'tail', p: [0.06, 0.38, 0.5], s: [0.21, 0.34, 0.4] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.05, 0.81, -0.03], s: [0.17, 0.4, 0.37] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.06, 0.24, -0.37], s: [0.19, 0.31, 0.33] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.27, 0.23, -0.16], s: [0.41, 0.32, 0.28] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.26, 0.19, 0.23], s: [0.34, 0.38, 0.66] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.21, 0.21, 0.18], s: [0.28, 0.36, 0.36] },
      { g: 'ball', m: 'glow', b: 'armL', p: [-0.01, 0.85, 0.03], s: [0.07, 0.24, 0.21], f: 'g' },
    ],
  },
  // [C122] Leaper (Skokoun): clean mesh from the Hunyuan template (blender/monsters/hunter_families.py LEAPER,
  // docs/notes/c122-leaper.md); printed by hunter_wiring.py. Front + middle leg of a side = legL / legR, the huge
  // folded hind legs = legBL / legBR (stretched back in the leap); jaw = the lower jaw with the glowing throat sac.
  leaper: {
    footprint: 0.383,
    gait: 'quad',
    model: { file: 'leaper', footprint: 0.383 },
    bones: {
      body: { at: [0, 0.55, 0.05], parent: 'root' },
      head: { at: [0, 0.6, -0.36], parent: 'body' },
      jaw: { at: [0, 0.52, -0.4], parent: 'head' },
      legL: { at: [-0.22, 0.45, -0.32], parent: 'root' },
      legR: { at: [0.22, 0.45, -0.32], parent: 'root' },
      legBL: { at: [-0.25, 0.6, 0.08], parent: 'root' },
      legBR: { at: [0.25, 0.6, 0.08], parent: 'root' },
    },
    anim: {
      stepShare: 0.26, legSwing: 18, armSwing: 0, bob: 0.012, sway: 2, lean: 3, tailSway: 0,
      windup: { body: 8, head: -6, jaw: -20, legBL: 20, legBR: 20, legL: -10, legR: -10 },
      attack: { body: -8, head: -14, jaw: -45, legL: 20, legR: 20 },
      leap: { head: 8, jaw: -35, legL: 40, legR: 40, legBL: -45, legBR: -45 },
      // [C132] death pose + fall (docs/notes/c132-leaper.md, hunter_families LEAPER review_poses.death / death_fall)
      death: { body: 4, head: -12, jaw: -40, legL: [22, -25], legR: [22, 25], legBL: [-25, -15], legBR: [-25, 15] },
      deathFall: { roll: 10, pitch: 6, sink: 0.12 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.53, -0.01], s: [0.98, 0.59, 0.88] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.65, -0.46], s: [0.74, 0.31, 0.55] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [0, 0.4, -0.47], s: [0.71, 0.27, 0.54] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.35, 0.28, -0.37], s: [0.41, 0.53, 0.61] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.34, 0.27, -0.37], s: [0.4, 0.53, 0.59] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.43, 0.5, 0.32], s: [0.57, 1, 0.71] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.43, 0.5, 0.32], s: [0.57, 1, 0.72] },
      { g: 'ball', m: 'glow', b: 'head', p: [0, 0.77, -0.46], s: [0.21, 0.05, 0.13], f: 'g' },
    ],
  },
  // [C122] Burrower (Rypák): clean mesh from the Hunyuan template (blender/monsters/hunter_families.py BURROWER,
  // docs/notes/c122-burrower.md); printed by hunter_wiring.py. Digging arms = armL / armR (armSwing = legSwing: tripod
  // walk), middle legs legL / legR, hind legs legBL / legBR; head = upper petals, jaw = lower petals (parent body).
  // [C132] + anim.death / deathFall (collapse: legs splay out, mouth gapes, tips onto the left side and the snout,
  // sinks 0.3 into the ground; docs/notes/c132-burrower.md), parts re-printed after the detail rebuild.
  burrower: {
    footprint: 0.329,
    gait: 'quad',
    model: { file: 'burrower', footprint: 0.329 },
    bones: {
      body: { at: [0, 0.5, 0.1], parent: 'root' },
      head: { at: [0, 0.72, -0.38], parent: 'body' },
      jaw: { at: [0, 0.44, -0.38], parent: 'body' },
      armL: { at: [-0.35, 0.46, -0.12], parent: 'body' },
      armR: { at: [0.33, 0.45, -0.12], parent: 'body' },
      legL: { at: [-0.4, 0.42, 0.16], parent: 'root' },
      legR: { at: [0.4, 0.4, 0.28], parent: 'root' },
      legBL: { at: [-0.4, 0.4, 0.74], parent: 'root' },
      legBR: { at: [0.4, 0.4, 0.62], parent: 'root' },
    },
    anim: {
      stepShare: 0.22, legSwing: 14, armSwing: 14, bob: 0.006, sway: 2, lean: 2, tailSway: 0,
      windup: { body: 6, head: 22, jaw: -22, armL: [40, -8], armR: [55, 8] },
      attack: { body: -8, head: -6, jaw: 10, armL: [-15, 0], armR: [-25, 0] },
      leap: { head: 15, jaw: -20, armL: [45, 0], armR: [45, 0], legL: 25, legR: 25, legBL: -25, legBR: -25 },
      death: { body: -4, head: 14, jaw: -30, armL: [-18, -22], armR: [-26, 18], legL: [8, -30], legR: [8, 30], legBL: [-10, -26], legBR: [-10, 26] },
      deathFall: { roll: 12, pitch: 7, sink: 0.3 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.56, 0.51], s: [1.15, 0.88, 2.05] },
      { g: 'ball', m: 'skin', b: 'head', p: [-0.01, 0.72, -0.53], s: [0.56, 0.3, 0.48] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [-0.01, 0.42, -0.48], s: [0.56, 0.3, 0.4] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.53, 0.32, -0.44], s: [0.57, 0.63, 0.92] },
      { g: 'ball', m: 'skin', b: 'armR', p: [0.51, 0.31, -0.44], s: [0.57, 0.59, 0.91] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.64, 0.29, 0.1], s: [0.6, 0.51, 0.42] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.59, 0.28, 0.36], s: [0.57, 0.54, 0.44] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.61, 0.23, 0.78], s: [0.51, 0.46, 0.33] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.63, 0.26, 0.63], s: [0.58, 0.51, 0.28] },
      { g: 'ball', m: 'glow', b: 'body', p: [0, 0.58, -0.42], s: [0.25, 0.22, 0.08], f: 'g' },
    ],
  },
  // [C122] Abyssal (Hlubinář): clean mesh from the Hunyuan template (blender/monsters/hunter_families.py ABYSSAL,
  // docs/notes/c122-abyssal.md, c132-abyssal.md); printed by hunter_wiring.py. [C132] 8 legs (a 4th pair copied from
  // the hind legs): front + middle leg of a side = legL / legR, hind + 4th = legBL / legBR; the tentacle crowns round
  // the mouth = armL / armR (parent head), jaw = the gullet plug + the middle tentacles (opens with the mouth).
  abyssal: {
    footprint: 0.32,
    gait: 'quad',
    model: { file: 'abyssal', footprint: 0.32 },
    bones: {
      body: { at: [0, 0.63, 0.35], parent: 'root' },
      head: { at: [0, 0.7, -0.14], parent: 'body' },
      jaw: { at: [0, 0.64, -0.22], parent: 'head' },
      armL: { at: [-0.2, 0.58, -0.3], parent: 'head' },
      armR: { at: [0.2, 0.58, -0.3], parent: 'head' },
      legL: { at: [-0.24, 0.52, 0.03], parent: 'root' },
      legR: { at: [0.24, 0.52, 0.03], parent: 'root' },
      legBL: { at: [-0.3, 0.49, 0.69], parent: 'root' },
      legBR: { at: [0.3, 0.49, 0.69], parent: 'root' },
    },
    anim: {
      stepShare: 0.22, legSwing: 12, armSwing: 6, bob: 0.006, sway: 2, lean: 2, tailSway: 0,
      windup: { body: 6, head: 16, jaw: -30, armL: [-20, -18], armR: [-20, 18] },
      attack: { body: -6, head: -14, jaw: -40, armL: [30, 6], armR: [30, -6] },
      leap: { head: 10, jaw: -25, armL: [-30, -10], armR: [-30, 10], legL: 12, legR: 12, legBL: -25, legBR: -25 },
      death: { body: -4, head: -10, jaw: -45, armL: [28, 16], armR: [28, -16], legR: [10, 12], legL: [10, -30], legBR: [-10, 12], legBL: [-10, -30] },
      deathFall: { roll: 6, pitch: 5, sink: 0.2 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.64, 0.59], s: [1.1, 0.72, 1.7] },
      { g: 'ball', m: 'skin', b: 'head', p: [0, 0.67, -0.22], s: [0.85, 0.55, 0.53] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [0, 0.37, -0.36], s: [0.33, 0.65, 0.42] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.38, 0.42, -0.44], s: [0.55, 0.54, 0.48] },
      { g: 'ball', m: 'skin', b: 'armR', p: [0.38, 0.42, -0.44], s: [0.55, 0.54, 0.48] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.55, 0.33, -0.19], s: [0.84, 0.66, 0.83] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.55, 0.33, -0.19], s: [0.84, 0.66, 0.83] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.6, 0.33, 0.74], s: [0.76, 0.66, 0.67] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.6, 0.33, 0.74], s: [0.76, 0.66, 0.67] },
      { g: 'ball', m: 'glow', b: 'head', p: [0, 0.65, -0.33], s: [0.24, 0.24, 0.09], f: 'g' },
    ],
  },
  // [C122] Lurer (Lákavec): clean mesh from the Hunyuan template (blender/monsters/hunter_families.py LURER,
  // docs/notes/c122-lurer.md); printed by hunter_wiring.py. 8 spider legs on 4 bones (legs 1 + 3 of a side = legL / legR,
  // 2 + 4 = legBL / legBR: alternating tetrapod); the two lure stalks with the glowing bulbs = armL / armR (parent head,
  // the weak spots); head = skull + upper jaws, jaw = the lower jaws.
  lurer: {
    footprint: 0.338,
    gait: 'quad',
    model: { file: 'lurer', footprint: 0.338 },
    bones: {
      body: { at: [0, 0.62, 0.3], parent: 'root' },
      head: { at: [0, 0.66, -0.08], parent: 'body' },
      jaw: { at: [0, 0.5, -0.13], parent: 'head' },
      armL: { at: [-0.1, 0.77, -0.27], parent: 'head' },
      armR: { at: [0.1, 0.77, -0.26], parent: 'head' },
      legL: { at: [-0.2, 0.47, 0.08], parent: 'root' },
      legR: { at: [0.2, 0.48, 0.12], parent: 'root' },
      legBL: { at: [-0.2, 0.49, 0.27], parent: 'root' },
      legBR: { at: [0.2, 0.48, 0.36], parent: 'root' },
    },
    anim: {
      stepShare: 0.24, legSwing: 16, armSwing: 6, bob: 0.01, sway: 2, lean: 3, tailSway: 0,
      windup: { body: 8, head: 15, jaw: -40, armL: [25, -10], armR: [25, 10] },
      attack: { body: -8, head: -15, jaw: -45, armL: [-15, 0], armR: [-15, 0] },
      leap: { head: 8, jaw: -30, armL: [-30, 0], armR: [-30, 0], legL: 30, legR: 30, legBL: -30, legBR: -30 },
      death: { body: -5, head: -20, jaw: -50, armL: [-40, 15], armR: [-40, -15], legR: [12, 30], legL: [12, -30], legBR: [-12, 30], legBL: [-12, -30] },
      deathFall: { roll: 20, pitch: 8, sink: 0.12 },
    },
    parts: [
      { g: 'ball', m: 'skin', b: 'body', p: [0, 0.67, 0.65], s: [0.65, 0.66, 1.81] },
      { g: 'ball', m: 'skin', b: 'head', p: [0.01, 0.64, -0.27], s: [0.6, 0.42, 0.55] },
      { g: 'ball', m: 'claw', b: 'jaw', p: [0, 0.43, -0.31], s: [0.54, 0.29, 0.48] },
      { g: 'ball', m: 'skin', b: 'armL', p: [-0.18, 0.76, -0.62], s: [0.22, 0.42, 0.76] },
      { g: 'ball', m: 'skin', b: 'armR', p: [0.19, 0.76, -0.6], s: [0.24, 0.42, 0.74] },
      { g: 'cyl', m: 'skin', b: 'legL', p: [-0.46, 0.28, -0.09], s: [0.6, 0.53, 1.04] },
      { g: 'cyl', m: 'skin', b: 'legR', p: [0.46, 0.27, -0.06], s: [0.59, 0.55, 1.08] },
      { g: 'cyl', m: 'skin', b: 'legBL', p: [-0.48, 0.28, 0.34], s: [0.66, 0.53, 1.23] },
      { g: 'cyl', m: 'skin', b: 'legBR', p: [0.48, 0.27, 0.47], s: [0.65, 0.53, 0.81] },
      { g: 'ball', m: 'glow', b: 'armR', p: [0.24, 0.75, -0.84], s: [0.1, 0.32, 0.21], f: 'g' },
      { g: 'ball', m: 'glow', b: 'armL', p: [-0.23, 0.75, -0.85], s: [0.09, 0.32, 0.23], f: 'g' },
    ],
  },
});

/** Family drawn when a type names one this file does not know */
export const MONSTER_SHAPE_FALLBACK = 'crawler';

/** Bones the animation knows (MonstersView); a family uses any subset ('root' is the ground frame) */
// [C119] + leg chains of the 'animal' gait (shin* = elbow / stifle, paw* = wrist / hock, parents leg* -> shin*) and the
// spitter's 'sac'. Appended: the first ten keep their indices. COPY in blender/monsters/monster_common.py GAME_BONES
// (the models store bone indices in _MONB) - change both.
export const MONSTER_BONES = Object.freeze(['body', 'head', 'jaw', 'tail', 'armL', 'armR', 'legL', 'legR', 'legBL', 'legBR',
  'shinL', 'shinR', 'shinBL', 'shinBR', 'pawL', 'pawR', 'pawBL', 'pawBR', 'sac']);

/** [C80] Colour roles (index = the role number in MonstersView and in the model's monInfo attribute) */
export const MONSTER_ROLES = Object.freeze(['skin', 'dark', 'bone', 'glow', 'claw']);
