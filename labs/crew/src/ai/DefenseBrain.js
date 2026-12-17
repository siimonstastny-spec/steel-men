// STEEL MEN: Crew - AI of an allied bot in the Defense mode (block C24): a source of commands inside the simulation
// (same command shape as the player's), made by createBrain (MechBrain.js) when match.coop. Deterministic (own Rng
// seeded from the round seed and the mech index), no DOM / three.js, allocation-free per tick.
//
// Every thinkSeconds: target = the visible monster with the best score (distance; x targetingMeShare when it is after
// this bot, x coreThreatShare when it goes for / strikes the building near it, x bossShare for a boss). Nothing in sight:
// the bot hunts - walks to the nearest monster hitting the building (round it), else to the nearest monster anywhere
// (within the leash) until one comes into sight; boss threat = a boss whose
// reach (+ bossAvoidMargin) covers the bot. Goal: back off from a threatening boss; ranged bots walk up to preferredRange
// of the target and back off inside minRange, melee-only bots walk at it; no target = the guard post (guardDistance from
// the building on the bot's spawn side). Goals stay within `leash` of the building and outside obstacles; an obstacle in
// the way is rounded by its corner (navigation.js detourPoint), then the feelers steer. Legs face the target (side steps when
// the mech can strafe), the torso aims at the monster's centre with the difficulty's aim error (x aimErrorShare), guns
// fire inside the fire cone (x fireConeShare), melee arms swing at any monster in reach in front, missiles lock monsters.
// Tuning: rules.ai (ARENA_AI, shared walking parameters) and rules.defense.ai (ARENA_DEFENSE.ai); difficulty from balance.
// C36: an arena with guardPosts (world.defense.guardPosts) replaces the guardDistance post: the mechs are split over the
// gate posts whose portals are open (D'Hondt on the number of open portals per gate, in mech index order - the player
// takes the first share), the bot faces the post's yaw there and chases within postLeash of it; when a monster gets
// closer to the building along the flow field than every guarded gate (breachMargin), the gate bots fall back to the
// post without portals (the square) until no such monster has lived for breachHoldSeconds.
// C60: service at the building (world.defense.service): a bot with a broken arm or below ARENA_DEFENSE.ai.serviceHpBelow
// of its max HP sets off during the break between waves (any number of bots), or during a wave when no monster is within
// ai.serviceQuietRadius of it and no other bot is on the way / servicing (one at a time: the defence is never left
// short; user 2026-12-10); once on the way it finishes even if monsters come, walks to
// ai.serviceGoalDistance (at most service.radius) from the building's footprint, presses `service` in the zone, stands (torso straight) until
// the service ends itself (everything repaired) and goes back to its post.
// C75: a gate post's fallback comes from the data (guardPosts[].fallback, else the first post without portals); a post with
// a width spreads the bots holding it along a line across its facing (spreadOnPost). Leaving the defenders' bunker after
// the lift needs no own code: the hangar walls are map obstacles, so the bot follows the mech grid (navDirection) out
// through the doorway (its own team's light barrier lets it through), up the ramp to its post.
// [C109] Monster Hunter knock-down (minimum; C110 fills it): a downed bot (mech.downed > 0) skips perceive / decide /
// the leap dodge, targets the monster holding it (mech.pinnedBy, always in sight), aims at its weak spot nearest to the
// cockpit (in its jaws) within ±pin.twist of the legs, its pitch command minus pin.lie (the sim adds the lie), and its
// melee arms swing as soon as the monster is in reach (the throw-off). The other bots need nothing new: in Monster Hunter
// the holder is the one monster, so their perceive targets it anyway.
// [C110] Monster Hunter matches get HunterBrain (a subclass, src/ai/HunterBrain.js; createBrain picks it): the Hunter
// branches here (leapDodge, the C105 ranges, no leash) are only the C107 / C109 minimum a DefenseBrain on a Hunter match
// still plays - dev/hunter-checks.js measures it as "before". Changing shared code here changes HunterBrain too.

import { Rng, seedFrom } from '../sim/Rng.js';
import { angleDiff, approach, approachAngle, clamp, clampAngleAround, wrapAngle, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { createHit, weakSpotCenter } from '../sim/raycast.js';
import { lieOf, twistLimit } from '../sim/mech.js';   // [C109] knocked down
import { WEAPON_KIND } from '../sim/world.js';
import { isShotRay } from '../sim/shotRay.js';   // [C149 round 3] no sniper shot while the torso leads for a cannon
import { LOCK, lockWeapon } from '../sim/lock.js';
import { auxBotCommand } from '../sim/auxWeapons.js';   // [C85] torso / legs slot weapons
import { activeBotCommand } from '../sim/activeAbilities.js';   // [C86] active abilities
import { createShieldState, resetShieldState, hashShieldState, clearShieldTriggers, shieldBotCommand, inShieldFront }
  from './shieldTactics.js';   // [C108] raised arm shield
import { isMonsterRef, monsterAimY } from '../sim/monsterRef.js';
import { MONSTER_STATE, TARGET_CORE } from '../sim/monsters.js';
import { hiddenForTargets } from '../sim/monsterSig.js';   // [C112] import-free module
import { distToBox, flowDistance } from '../sim/defenseWorld.js';
import { pushOutOfObstacles } from '../sim/obstacleGrid.js';   // [C138 QA] goal out of the obstacles through the grid
import { clampToIsland } from '../sim/barriers.js';   // [C107 review] leap dodge stays on the island
import { DEFENSE_PHASE } from '../sim/defense.js';
import { inServiceZone, needsRepair } from '../sim/service.js';
import { detourPoint, lineOfSight, steer } from './navigation.js';
import { wayBlocked, createNavField, resetNavField, navDirection, hashNavField } from '../sim/structures.js';   // C74
import { createMechReach, resetMechReach, fillMechReach, mechReached } from '../sim/mechFlow.js';         // C75 (QA C77)

const EVEN = 1 / 3;   // even reactor split (energy.js)
const EPS = 1e-6;
const HALF = 0.5;     // orbit side coin flip
const dodgeGoal = { x: 0, z: 0 };   // [C107] leapDodge scratch (clampToIsland)
const _spot = { x: 0, y: 0, z: 0, r: 0 };   // [C109] weak spot scratch (weakSpotCenter)

export class DefenseBrain {
  constructor(sim, mech) {
    this.mech = mech;
    this.cfg = sim.rules.ai;
    // [C105] Monster Hunter (no building, sim.core null): ARENA_DEFENSE.hunter.ai replaces some keys (ranges for giants);
    // no posts (the bot's start point is its 'post' between waves), no leash, no service - it hunts the wave's monster
    this.hunter = !sim.core;
    this.dcfg = this.hunter ? { ...sim.rules.defense.ai, ...sim.rules.defense.hunter.ai } : sim.rules.defense.ai;
    this.diff = sim.world.difficulty;
    const c = this.cfg;
    this.k = {
      reverse: c.reverseBeyondDeg * DEG_TO_RAD,
      turnInPlace: c.turnInPlaceDeg * DEG_TO_RAD,
      feelerStep: c.feelerStepDeg * DEG_TO_RAD,
      sprintAlign: c.sprintAlignDeg * DEG_TO_RAD,
    };
    this.rng = new Rng(0);
    this.hit = createHit();
    this.shield = createShieldState();   // [C108] raised shield timing (shieldTactics.js)
    this.way = { x: 0, z: 0 };   // scratch: the point walked to this tick (goal or a detour corner)
    // block C74: bots never build, collect or repair, but walk round the players' structures: with a structure on the
    // straight way to the goal they follow their own field over the mech grid (structures.js navDirection); the
    // structures are obstacles, so the feelers, cover and line of sight see them anyway (low walls: shots pass over)
    this.navField = createNavField(sim);   // null = no structures in this world
    this.navDir = { x: 0, z: 0 };          // scratch
    const posts = sim.world.defense.guardPosts ?? [];
    this.postWeight = new Float64Array(Math.max(1, posts.length));   // scratch: open portals per post (choosePost)
    this.postCount = new Int32Array(Math.max(1, posts.length));      // scratch: mechs given to each post
    // C75 (QA C77): where the bot can walk with the players' walls standing (mechFlow.js fillMechReach over the mech grid)
    this.reach = createMechReach(sim);   // null = no mech grid
    this.reset(sim);
  }

  reset(sim) {
    const m = this.mech;
    const c = this.cfg;
    this.rng.seed((seedFrom(sim.seed) ^ Math.imul(m.index + 1, c.seedMix)) >>> 0);
    this.target = -1;          // monster pool slot
    this.targetId = 0;         // ... and its id (a reused slot is another monster)
    resetShieldState(this.shield);   // [C108]
    this.hunt = -1;           // nothing in sight: the monster it goes looking for (slot) ...
    this.huntId = 0;           // ... and its id
    this.visible = false;
    this.seeTime = 0;
    this.targetDist = 0;
    this.evade = false;        // a boss reaches this bot
    this.evadeX = 0; this.evadeZ = 0;
    this.thinkTimer = (c.thinkSeconds * (m.index % 4)) / 4;   // staggered decisions
    resetNavField(this.navField);   // C74 review V1: the tick starts from 0 again (the field would wait for the old tick)
    this.orbitDir = this.rng.chance(HALF) ? 1 : -1;
    this.aimYaw = wrapAngle(m.legYaw + m.twist);
    this.aimPitch = m.pitch;
    this.wantYaw = this.aimYaw;
    this.wantPitch = 0;
    this.errYaw = 0; this.errPitch = 0;
    this.leadDist = 0;   // [C149 round 3] aim(): lead length (m) for the projectile arm; fire() holds a hitscan arm over it
    this.leadTick = -1;  // [C149 round 3] the tick leadDist belongs to
    this.errTargetYaw = 0; this.errTargetPitch = 0;
    this.wanderTimer = 0;
    this.lockTimer = 0;
    this.postMask = -1;        // sim.defense.openMask the post was chosen for (-1 = choose now)
    // C36 arena guard posts (-1 = none / not chosen)
    this.gatePost = -1;        // index of the gate post given to this mech
    this.fallbackPost = -1;    // index of the post without portals (the square)
    this.postIndex = -1;       // post held now (gatePost, or fallbackPost while breached)
    this.breach = false;       // a monster got past every guarded gate
    this.breachHold = 0;       // s the breach still holds after the last such monster (C36 QA: no flicker between posts)
    this.postYaw = NaN;       // facing at the post (NaN = none: the old guardDistance post)
    this.serviceGo = false;    // C60: on the way to / in the service at the building
    resetMechReach(this.reach);   // C75: filled again on the first decision (also after a respawn: another place)
    this.reachVersion = -1;       // sim.structures.version of the last fill (-1 = none)
    this.updatePost(sim);
    this.goalX = this.postX; this.goalZ = this.postZ;
  }

  /**
   * Guard post: guardDistance from the building towards the open portal nearest to the bot's spawn side (by mech index
   * when it spawns at the centre); chosen again whenever another portal opens (sim.defense.openMask).
   * C36: an arena with guardPosts uses those instead (choosePost / applyPost).
   */
  updatePost(sim) {
    const m = this.mech;
    const core = sim.core;
    const d = sim.defense;
    this.postMask = d.openMask;
    if (!core) {   // [C105] Monster Hunter: its start point (no building, no portals)
      this.postYaw = NaN;
      this.postX = m.spawn.x; this.postZ = m.spawn.z;
      return;
    }
    const posts = sim.world.defense.guardPosts ?? [];
    if (posts.length > 0) {
      this.choosePost(sim, posts);
      if (this.applyPost(posts)) return;
    }
    this.postYaw = NaN;
    let ux = m.spawn.x - core.x, uz = m.spawn.z - core.z;
    let ul = Math.sqrt(ux * ux + uz * uz);
    if (ul < EPS) {
      const a = (2 * Math.PI * m.index) / sim.mechs.length;
      ux = Math.cos(a); uz = Math.sin(a); ul = 1;
    }
    ux /= ul; uz /= ul;
    const portals = sim.world.defense.portals;
    let best = -Infinity, bx = ux, bz = uz;
    for (let k = 0; k < d.openPortals; k++) {
      const p = portals[d.portalOrder[k]];
      const px = p.x - core.x, pz = p.z - core.z;
      const pl = Math.sqrt(px * px + pz * pz);
      if (pl < EPS) continue;
      const dot = (px * ux + pz * uz) / pl;
      if (dot > best + EPS) { best = dot; bx = px / pl; bz = pz / pl; }
    }
    this.postX = core.x + bx * this.dcfg.guardDistance;
    this.postZ = core.z + bz * this.dcfg.guardDistance;
  }

  /**
   * C36: the gate post of this mech - the posts weighted by their open portals, the mechs 0..index handed out one by one
   * to the post with the highest weight / (mechs given + 1) (ties: lower index); no gate with an open portal = the
   * fallback post.
   */
  choosePost(sim, posts) {
    const open = sim.defense.openMask;
    const w = this.postWeight, n = this.postCount;
    let any = false;
    this.fallbackPost = -1;
    for (let i = 0; i < posts.length; i++) {
      const ps = posts[i].portals;
      let k = 0;
      for (let j = 0; j < ps.length; j++) if ((open & (1 << ps[j])) !== 0) k++;
      w[i] = k;
      n[i] = 0;
      if (k > 0) any = true;
      if (ps.length === 0 && this.fallbackPost < 0) this.fallbackPost = i;
    }
    if (!any) { this.gatePost = this.fallbackPost; return; }
    let pick = -1;
    for (let r = 0; r <= this.mech.index; r++) {
      pick = -1;
      let best = 0;
      for (let i = 0; i < posts.length; i++) {
        const q = w[i] / (n[i] + 1);
        if (q > best + EPS) { best = q; pick = i; }
      }
      if (pick < 0) break;   // C75 review: no weight above EPS (cannot happen with `any`, a guard for n[-1])
      n[pick]++;
    }
    if (pick < 0) { this.gatePost = this.fallbackPost; return; }
    this.gatePost = pick;
    // C75: the gate's own fallback post from the data (guardPosts[].fallback), else the first post without portals
    const fb = posts[pick].fallback;
    if (Number.isInteger(fb) && fb >= 0 && fb < posts.length && fb !== pick) this.fallbackPost = fb;
  }

  /**
   * C75: a post with a width (guardPosts[].width, m) - the bots holding it stand side by side on a line across its
   * facing, evenly over the width in mech index order (bots only; players stand where they like), not in one point.
   * Moves postX / postZ off the post's centre (each think: other bots come and go).
   */
  spreadOnPost(sim, posts) {
    const i = this.postIndex;
    const p = posts[i];
    const width = p.width;
    this.postX = p.x; this.postZ = p.z;
    if (!(width > 0)) return;
    const brains = sim.brains;
    let n = 0, rank = 0;
    for (let j = 0; j < brains.length; j++) {
      const b = brains[j];
      if (!b || b.postIndex !== i || !sim.mechs[j].alive) continue;
      if (j < this.mech.index) rank++;
      n++;
    }
    if (n <= 1) return;
    const s = width * ((rank + HALF) / n - HALF);   // m along the line across the facing
    this.postX = p.x + Math.cos(p.yaw) * s;
    this.postZ = p.z - Math.sin(p.yaw) * s;
  }

  /** C36: holds the gate post, or the fallback while breached; false = no usable post (the old guardDistance post) */
  applyPost(posts) {
    const i = this.breach && this.fallbackPost >= 0 ? this.fallbackPost : this.gatePost;
    this.postIndex = i;
    if (i < 0) return false;
    const p = posts[i];
    this.postX = p.x;
    this.postZ = p.z;
    this.postYaw = p.yaw;
    return true;
  }

  /**
   * C36: a living monster nearer to the building along the flow field than every gate post with an open portal
   * (- breachMargin) got through: the gate bots fall back (each thinkSeconds; back to the gate once none has been left
   * for breachHoldSeconds)
   */
  checkBreach(sim, posts) {
    let breach = false;
    if (this.gatePost >= 0 && this.gatePost !== this.fallbackPost && this.fallbackPost >= 0) {
      let limit = Infinity;
      for (let i = 0; i < posts.length; i++) if (this.postWeight[i] > 0 && posts[i].flow < limit) limit = posts[i].flow;
      limit -= this.dcfg.breachMargin;
      const flow = sim.world.defense.flow;
      const list = sim.monsters.list;
      for (let i = 0; i < list.length && !breach; i++) {
        const o = list[i];
        if (o.alive && flowDistance(flow, o.x, o.z) < limit) breach = true;
      }
      // C36 QA hysteresis: falls back at once, goes back to the gate only after breachHoldSeconds without such a monster
      if (breach) this.breachHold = this.dcfg.breachHoldSeconds;
      else if (this.breach) { this.breachHold -= this.cfg.thinkSeconds; breach = this.breachHold > 0; }
    } else this.breachHold = 0;
    if (breach !== this.breach) { this.breach = breach; this.applyPost(posts); }
  }

  hash(add) {
    hashNavField(this.navField, add);   // C74
    add(this.rng.state & 0xffff); add(this.rng.state >>> 16);
    add(this.target); add(this.targetId); add(this.visible ? 1 : 0); add(this.seeTime); add(this.targetDist);
    add(this.evade ? 1 : 0); add(this.evadeX); add(this.evadeZ); add(this.thinkTimer); add(this.orbitDir);
    add(this.aimYaw); add(this.aimPitch); add(this.wantYaw); add(this.wantPitch); add(this.errYaw); add(this.errPitch);
    add(this.errTargetYaw); add(this.errTargetPitch); add(this.wanderTimer); add(this.lockTimer);
    add(this.goalX); add(this.goalZ); add(this.hunt); add(this.huntId);
    add(this.postX); add(this.postZ); add(this.postMask);
    add(this.gatePost); add(this.fallbackPost); add(this.postIndex); add(this.breach ? 1 : 0); add(this.breachHold);
    add(this.serviceGo ? 1 : 0);   // C60
    hashShieldState(this.shield, this.mech, add);   // [C108] only a mech with a raisable shield
    if (this.reachVersion >= 0) { add(this.reachVersion); add(this.reach.ok ? 1 : 0); }   // C75 (QA C77): only with walls
  }

  /** Every arm still attached is a melee weapon (walks right at monsters) */
  meleeOnly() {
    const arms = this.mech.arms;
    let any = false;
    for (let i = 0; i < arms.length; i++) {
      if (!arms[i].alive) continue;
      if (arms[i].weapon.kind !== WEAPON_KIND.melee) return false;
      any = true;
    }
    return any;
  }

  /** Speed of the first working shooting weapon's shots (target leading) */
  shotSpeed() {
    const arms = this.mech.arms;
    for (let i = 0; i < arms.length; i++) {
      if (arms[i].alive && arms[i].weapon.projectileSpeed > 0) return arms[i].weapon.projectileSpeed;
    }
    return 0;
  }

  // ------------------------------------------------------------------ per tick
  think(sim, cmd, dt) {
    const m = this.mech;
    cmd.centerTorso = false;
    cmd.legsAlign = false;
    for (let i = 0; i < m.arms.length; i++) cmd[m.arms[i].mount.trigger] = false;
    clearShieldTriggers(m, cmd);   // [C108] shield mounts without an arm too
    cmd.lockTarget = false;
    cmd.lockIndex = -1;
    cmd.service = false;
    cmd.ability1 = false; cmd.ability2 = false;   // [C85] torso / legs slot (auxBotCommand at the end)
    if (!m.alive) this.serviceGo = false;   // C60: a wreck does not hold the one service slot of a wave
    if (!m.alive || !sim.monsters) { cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.sprint = false; return; }

    if (sim.defense.openMask !== this.postMask) this.updatePost(sim);   // a portal opened
    if (this.service(sim, cmd, dt)) return;   // C60
    this.thinkTimer -= dt;
    if (this.target >= 0) {
      const o = sim.monsters.list[this.target];
      if (!o.alive || o.id !== this.targetId) { this.target = -1; this.visible = false; this.thinkTimer = 0; }
    }
    const downed = m.downed > 0 && m.pinnedBy >= 0;   // [C109] knocked down: the holder is the target
    if (this.thinkTimer <= 0) {
      this.thinkTimer += this.cfg.thinkSeconds;
      if (!downed) {
        this.perceive(sim);
        this.decide(sim);
      }
    }
    if (downed) this.pinned(sim, dt);
    else if (this.hunter) this.leapDodge(sim);   // [C107] out of a landing circle (every tick while a monster flies)
    const t0 = this.target >= 0 ? sim.monsters.list[this.target] : null;
    // [C112] under the ground / sea (Monster Hunter signatures in use only): it still walks there, but no aim, lock or fire
    const t = t0 && hiddenForTargets(sim, t0) ? null : t0;
    this.updateTimers(dt);
    this.move(sim, cmd, t0);
    this.aim(sim, cmd, t, dt);
    this.energy(sim, cmd);
    this.lockOn(sim, cmd, t);
    this.fire(sim, cmd, t);
    // [C85] torso / legs slot weapons on the monster in sight (stopsToFire: stands for it)
    const seen = t && this.visible && this.seeTime >= this.diff.reactionTime ? t : null;
    auxBotCommand(sim, m, cmd, seen);
    // [C86] active abilities on the monster in sight (charge / hop / jetpack leap); a Defense bot never flees (service)
    activeBotCommand(sim, m, cmd, seen, false);
    // [C108] raise the shield while a monster's wind-up aims at this bot from in front
    if (m.def.hasShieldRaise) shieldBotCommand(sim, m, cmd, this.shield, this.windupAtMe(sim), dt);
  }

  /**
   * [C109] Knocked down: the monster holding the mech (pinnedBy) is the target, in sight (its jaws are over the cockpit);
   * the reaction time runs on from 0 when it was not the target yet (seeTime + dt: no perceive while downed)
   */
  pinned(sim, dt) {
    const m = this.mech;
    const o = sim.monsters.list[m.pinnedBy];
    if (!o || !o.alive) return;
    if (this.target !== m.pinnedBy || this.targetId !== o.id) this.seeTime = 0;
    else this.seeTime += dt;
    this.target = m.pinnedBy;
    this.targetId = o.id;
    this.visible = true;
    this.hunt = -1; this.huntId = 0;
    const dx = o.x - m.x, dz = o.z - m.z;
    this.targetDist = Math.sqrt(dx * dx + dz * dz);
  }

  /**
   * [C109] Aim point of a knocked-down bot: the holder's weak spot nearest to the cockpit (in its jaws), into `_spot`;
   * false = the monster's type has no weak spot (aim at its centre as usual)
   */
  pinSpot(sim, t) {
    const def = sim.world.defense;
    const type = def.types[t.type];
    const spots = type?.weakSpots;
    if (!spots || spots.length === 0) return false;
    const m = this.mech;
    const tier = def.tiers[t.tier];
    const ey = sim.rules.mech.eyeHeight + m.alt;
    let best = -1, bestD = Infinity;
    for (let k = 0; k < spots.length; k++) {
      weakSpotCenter(t, type, tier, k, _spot);
      const dx = _spot.x - m.x, dy = _spot.y - ey, dz = _spot.z - m.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) { bestD = d; best = k; }
    }
    weakSpotCenter(t, type, tier, best, _spot);
    return true;
  }

  /** [C108] A living monster winds up an attack on this mech (MONSTER_STATE.WINDUP, strikeTarget) from in front of it */
  windupAtMe(sim) {
    const m = this.mech;
    const list = sim.monsters.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o.alive && o.state === MONSTER_STATE.WINDUP && o.strikeTarget === m.index && inShieldFront(sim, m, o.x, o.z)) return true;
    }
    return false;
  }

  /**
   * [C107] Monster Hunter, the minimum (C109 dodges properly): a bot within the landing circle of a monster in flight
   * (state LEAP: the landing point leapEX / leapEZ, the attack's radius + mech radius + ai.leapDodgeMargin) takes a goal
   * straight out of it, leapDodgeMargin beyond that edge (overrides decide's goal until the next decide). Deterministic.
   */
  leapDodge(sim) {
    const m = this.mech;
    const list = sim.monsters.list;
    const types = sim.world.defense.types;
    const margin = this.dcfg.leapDodgeMargin ?? 0;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive || o.state !== MONSTER_STATE.LEAP || o.atk < 0) continue;
      const at = types[o.type]?.attacks?.[o.atk];
      if (!at) continue;
      // [C115] the landing circle by the monster's size (Monster Hunter waves.scale; 1 otherwise), as monsters.js land
      const r = at.radius * (o.scale ?? 1) + sim.rules.mech.radius + margin;
      let dx = m.x - o.leapEX, dz = m.z - o.leapEZ;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d >= r) continue;
      if (d > EPS) { dx /= d; dz /= d; } else { dx = -Math.sin(m.legYaw); dz = -Math.cos(m.legYaw); }
      // [C107 review] out of the circle, but never into the deep water (round island; no-op without water)
      dodgeGoal.x = o.leapEX + dx * (r + margin);
      dodgeGoal.z = o.leapEZ + dz * (r + margin);
      clampToIsland(sim.world.arena, dodgeGoal, sim.rules.mech.radius);
      this.goalX = dodgeGoal.x;
      this.goalZ = dodgeGoal.z;
      return;
    }
  }

  // ------------------------------------------------------------------ C60 service at the building
  /** Broken arm, or below ai.serviceHpBelow of the max HP (never above the cap: the service could not fix it) */
  wantsService(svc) {
    const m = this.mech;
    for (let i = 0; i < m.arms.length; i++) if (!m.arms[i].alive) return true;
    return m.hp < m.maxHp * Math.min(this.dcfg.serviceHpBelow, svc.cap) - EPS;
  }

  /**
   * Service goal: goalDistance out from the point of the building's footprint nearest to the bot (moved out of
   * obstacles like decide's goals)
   */
  servicePoint(sim, svc) {
    const m = this.mech;
    const core = sim.core;
    const nx = clamp(m.x, core.minX, core.maxX), nz = clamp(m.z, core.minZ, core.maxZ);
    let ux = m.x - nx, uz = m.z - nz;
    let ul = Math.sqrt(ux * ux + uz * uz);
    if (ul < EPS) { ux = m.x - core.x; uz = m.z - core.z; ul = Math.sqrt(ux * ux + uz * uz); }
    if (ul < EPS) { ux = 0; uz = 1; ul = 1; }
    const p = this.way;
    const gd = clamp(this.dcfg.serviceGoalDistance, 0, svc.radius);   // inside the zone
    p.x = nx + (ux / ul) * gd;
    p.z = nz + (uz / ul) * gd;
    const fit = sim.rules.mech.radius + this.dcfg.detourMargin;
    pushOutOfObstacles(sim.world.arena, p, fit, sim.rules.sim.gridCollideMargin);   // [C138 QA] = the loop over obstacles
    this.goalX = p.x; this.goalZ = p.z;
  }

  /** C60: another bot's brain is on the way to / in the service (fixed brain order: deterministic) */
  otherBotServicing(sim) {
    const brains = sim.brains;
    for (let i = 0; i < brains.length; i++) {
      const b = brains[i];
      if (b && b !== this && b.serviceGo === true) return true;
    }
    return false;
  }

  /** C60: a living monster within ai.serviceQuietRadius of this bot */
  monsterNear(sim) {
    const m = this.mech;
    const r = this.dcfg.serviceQuietRadius;
    const r2 = r * r;
    const list = sim.monsters.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      const dx = o.x - m.x, dz = o.z - m.z;
      if (dx * dx + dz * dz <= r2) return true;
    }
    return false;
  }

  /**
   * C60: the service rule (see the header). Returns true when it drove the bot this tick (the rest of think is skipped).
   */
  service(sim, cmd, dt) {
    const def = sim.world.defense;
    const svc = def.service;
    if (!svc) return false;
    const m = this.mech;
    if (!m.servicing) {
      if (!this.serviceGo) {
        if (!this.wantsService(svc)) return false;
        // during a wave (user 2026-12-10): only with no monster near this bot and no other bot on the way / servicing
        if (sim.defense.phase !== DEFENSE_PHASE.BREAK && (this.otherBotServicing(sim) || this.monsterNear(sim))) return false;
        this.serviceGo = true;
        this.servicePoint(sim, svc);
      } else if (!needsRepair(m, svc)) {   // repaired (the service ended itself): back to the post
        this.serviceGo = false;
        this.thinkTimer = 0;
        return false;
      }
    }
    this.target = -1; this.visible = false; this.hunt = -1; this.huntId = 0;
    if (m.servicing || inServiceZone(def, m.x, m.z)) {
      cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.sprint = false;
      if (!m.servicing) cmd.service = !m.serviceHeld;   // a press (the button released the tick before)
    } else {
      this.move(sim, cmd, null);
    }
    this.aim(sim, cmd, null, dt);
    this.energy(sim, cmd);
    return true;
  }

  updateTimers(dt) {
    const c = this.cfg;
    if (this.lockTimer > 0) this.lockTimer -= dt;
    // aim error: drifts towards a random offset re-rolled every aimWanderSeconds (smaller than in duels: small targets)
    this.wanderTimer -= dt;
    if (this.wanderTimer <= 0) {
      this.wanderTimer = c.aimWanderSeconds * this.rng.range(1 - c.wanderJitter, 1 + c.wanderJitter);
      const e = this.diff.aimError * this.dcfg.aimErrorShare;
      this.errTargetYaw = this.rng.range(-e, e);
      this.errTargetPitch = this.rng.range(-e, e) * c.errPitchShare;
    }
    const k = Math.min(1, c.aimWanderRate * dt);
    this.errYaw += (this.errTargetYaw - this.errYaw) * k;
    this.errPitch += (this.errTargetPitch - this.errPitch) * k;
  }

  // ------------------------------------------------------------------ perception / decisions (every thinkSeconds)
  perceive(sim) {
    const m = this.mech;
    const dc = this.dcfg;
    const list = sim.monsters.list;
    const core = sim.core;
    const types = sim.world.defense.types;
    const ex = m.x, ey = sim.rules.mech.eyeHeight + m.alt, ez = m.z;   // [C86 review] + alt (a jetpack leap, a roof)
    const range2 = this.diff.sightRange * this.diff.sightRange;
    let best = -1, bestScore = Infinity, bestD = 0;
    let threat = -1, threatD = Infinity, any = -1, anyD = Infinity;   // hunt candidates (out of sight is fine)
    this.evade = false;
    let evadeD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      const dx = o.x - m.x, dz = o.z - m.z;
      const d2 = dx * dx + dz * dz;
      const d = Math.sqrt(d2);
      if (o.boss) {   // keep out of a boss' reach
        const reach = o.radius + sim.rules.mech.radius + types[o.type].attack.range + dc.bossAvoidMargin;
        if (d < reach && d < evadeD) { evadeD = d; this.evade = true; this.evadeX = o.x; this.evadeZ = o.z; }
      }
      // threatens the building: goes for it, or strikes it right now (a monster chasing a mech hits it when next to it)
      // (C74 review D5: a monster going for / striking a structure is no threat to the building)
      const onCore = !!core   // [C105] no building in Monster Hunter
        && ((o.target < 0 && o.structure < 0) || (o.state !== MONSTER_STATE.WALK && o.strikeTarget === TARGET_CORE))
        && distToBox(o.x, o.z, core) <= dc.coreThreatRadius;
      if (onCore && d < threatD) { threatD = d; threat = i; }
      if (d < anyD) { anyD = d; any = i; }
      if (d2 > range2) continue;
      let score = d;
      if (o.target === m.index) score *= dc.targetingMeShare;
      else if (onCore) score *= dc.coreThreatShare;
      if (o.boss) score *= dc.bossShare;
      if (score >= bestScore) continue;
      if (!lineOfSight(sim, ex, ey, ez, o.x, monsterAimY(sim, o), o.z, this.hit)) continue;
      best = i; bestScore = score; bestD = d;
    }
    const same = best >= 0 && best === this.target && list[best].id === this.targetId;
    if (!same) this.seeTime = 0;
    this.target = best;
    this.targetId = best >= 0 ? list[best].id : 0;
    this.visible = best >= 0;
    if (best >= 0) { this.seeTime += this.cfg.thinkSeconds; this.targetDist = bestD; }
    // nothing in sight: hunt - first a monster hitting the building (round it), else the nearest monster anywhere
    const hunt = best >= 0 ? -1 : (threat >= 0 ? threat : any);
    this.hunt = hunt;
    this.huntId = hunt >= 0 ? list[hunt].id : 0;
  }

  decide(sim) {
    const m = this.mech;
    const dc = this.dcfg;
    const core = sim.core;
    const posts = sim.world.defense.guardPosts ?? [];
    if (posts.length > 0) this.checkBreach(sim, posts);   // C36
    const walled = this.walled(sim);   // C75 (QA C77): the players' structures stand - walk only where a mech gets
    if (posts.length > 0) this.checkReach(sim, posts, walled);
    if (this.postIndex >= 0 && this.postIndex < posts.length) this.spreadOnPost(sim, posts);   // C75: side by side
    let gx = this.postX, gz = this.postZ;
    const t = this.target >= 0 ? sim.monsters.list[this.target] : null;
    const h = this.hunt >= 0 ? sim.monsters.list[this.hunt] : null;
    if (this.evade) {
      let ax = m.x - this.evadeX, az = m.z - this.evadeZ;
      const al = Math.sqrt(ax * ax + az * az);
      if (al > EPS) { ax /= al; az /= al; } else { ax = 0; az = 1; }
      gx = m.x + ax * dc.preferredRange;
      gz = m.z + az * dc.preferredRange;
    } else if (t) {
      const dx = m.x - t.x, dz = m.z - t.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (this.meleeOnly()) { gx = t.x; gz = t.z; }
      else if (d > EPS && (d < dc.minRange || d > dc.preferredRange)) {   // too close / too far: to preferredRange
        gx = t.x + (dx / d) * dc.preferredRange; gz = t.z + (dz / d) * dc.preferredRange;
      } else { gx = m.x; gz = m.z; }   // in the band: hold
    } else if (h && h.alive && h.id === this.huntId) {   // out of sight: walk to it (round the building), fight on sight
      gx = h.x; gz = h.z;
    }
    // leash: never further than `leash` from the building (C36: postLeash from the arena guard post held);
    // [C105] Monster Hunter: no leash (the monster is the only thing to go for)
    if (core) {
      const onPost = this.postIndex >= 0;
      const ax = onPost ? this.postX : core.x, az = onPost ? this.postZ : core.z;
      const leash = onPost ? dc.postLeash : dc.leash;
      const cx = gx - ax, cz = gz - az;
      const cl = Math.sqrt(cx * cx + cz * cz);
      if (cl > leash) { gx = ax + (cx / cl) * leash; gz = az + (cz / cl) * leash; }
    }
    // a goal inside the building / a wall (backing off behind it): moved out to where the mech fits
    const p = this.way;
    p.x = gx; p.z = gz;
    const fit = sim.rules.mech.radius + dc.detourMargin;
    pushOutOfObstacles(sim.world.arena, p, fit, sim.rules.sim.gridCollideMargin);   // [C138 QA] = the loop over obstacles
    // C75 (QA C77): a goal behind the players' walls (a monster beyond them): back to the post, or hold and shoot
    if (walled && !mechReached(sim, this.reach, p.x, p.z)) {
      if (mechReached(sim, this.reach, this.postX, this.postZ)) { p.x = this.postX; p.z = this.postZ; } else { p.x = m.x; p.z = m.z; }
    }
    this.goalX = p.x; this.goalZ = p.z;
  }

  /**
   * C75 (QA C77): do the players' structures stand? Then the bot's reach (where a mech can walk from where it stands)
   * is filled again when they changed or after a reset / respawn - the bot cannot cross a wall, so its region holds
   * between two changes. Without structures: false and nothing changes (the hash as before).
   */
  walled(sim) {
    const st = sim.structures;
    if (!this.reach || !st || st.active === 0) return false;
    if (this.reachVersion !== st.version) {
      fillMechReach(sim, this.reach, this.mech.x, this.mech.z);
      this.reachVersion = st.version;
    }
    return true;
  }

  /**
   * C75 (QA C77): the post this bot should hold (the gate, or its fallback while breached) walled off from where it
   * stands (bots respawned in the bunker behind a wall the players built across the inner gate): it falls back to the
   * post's fallback chain, then its fallback post, then the nearest post it can reach (straight distance, ties: lower
   * index); none reachable = keeps the post (holds and shoots, decide never walks into the wall). A bot outside whose
   * post it can reach stays out there. Walls gone: the wanted post again.
   */
  checkReach(sim, posts, walled) {
    const want = this.breach && this.fallbackPost >= 0 ? this.fallbackPost : this.gatePost;
    if (want < 0) return;
    const pick = walled ? this.reachablePost(sim, posts, want) : want;
    if (pick === this.postIndex) return;
    const p = posts[pick];
    this.postIndex = pick;
    this.postX = p.x; this.postZ = p.z; this.postYaw = p.yaw;
  }

  reachablePost(sim, posts, want) {
    const r = this.reach;
    if (mechReached(sim, r, posts[want].x, posts[want].z)) return want;
    let fb = posts[want].fallback;
    for (let k = 0; k < posts.length && fb >= 0; k++) {
      if (mechReached(sim, r, posts[fb].x, posts[fb].z)) return fb;
      fb = posts[fb].fallback;
    }
    const own = this.fallbackPost;
    if (own >= 0 && mechReached(sim, r, posts[own].x, posts[own].z)) return own;
    const m = this.mech;
    let best = -1, bd = Infinity;
    for (let i = 0; i < posts.length; i++) {
      if (!mechReached(sim, r, posts[i].x, posts[i].z)) continue;
      const dx = posts[i].x - m.x, dz = posts[i].z - m.z;
      const d = dx * dx + dz * dz;
      if (d < bd - EPS) { bd = d; best = i; }
    }
    return best >= 0 ? best : want;
  }

  // ------------------------------------------------------------------ legs
  move(sim, cmd, t) {
    const m = this.mech;
    const c = this.cfg;
    const k = this.k;
    const dx = this.goalX - m.x, dz = this.goalZ - m.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    const walk = dist > this.dcfg.arriveDistance;
    let heading = m.legYaw;
    if (walk) {   // round the building / a wall in the way by its corner (the feelers alone get stuck on wide boxes)
      const r = sim.rules.mech.radius;
      const nd = this.navDir;
      if (this.navField && wayBlocked(sim, m.x, m.z, this.goalX, this.goalZ, r)
        && navDirection(sim, this.navField, m.x, m.z, this.goalX, this.goalZ, nd)) {
        heading = yawOf(nd.x, nd.z);   // C74 / C75 QA: a wall of the map or a structure in the way - along the mech grid
      } else {
        const w = this.way;
        detourPoint(sim, m.x, m.z, this.goalX, this.goalZ, r, this.dcfg.detourMargin, c.feelerRadiusShare, w);
        heading = yawOf(w.x - m.x, w.z - m.z);
      }
    }
    const threat = t ? yawOf(t.x - m.x, t.z - m.z) : NaN;
    cmd.strafe = 0;
    if (walk) {
      const look = Math.max(c.feelerMin, Math.hypot(m.speed, m.strafeSpeed) * c.feelerSeconds);
      heading = steer(sim, m.x, m.z, heading, look, sim.rules.mech.radius, k.feelerStep, c.feelerSteps,
        this.orbitDir, c.feelerRadiusShare);
      if (t && m.def.strafeSpeed > 0) { this.strafeTowards(cmd, threat, heading); return; }
    }
    const reverse = walk && !Number.isNaN(threat) && Math.abs(angleDiff(threat, heading)) > k.reverse;
    // standing: face the threat; at an arena guard post (C36) its yaw, else keep the legs
    const atPost = !Number.isNaN(this.postYaw) && this.goalX === this.postX && this.goalZ === this.postZ;
    const standYaw = !Number.isNaN(threat) ? threat : atPost ? this.postYaw : m.legYaw;
    const legHeading = reverse ? wrapAngle(heading + Math.PI) : (walk ? heading : standYaw);
    const diff = angleDiff(m.legYaw, legHeading);
    cmd.turn = clamp(-diff * c.turnGain, -1, 1);
    let throttle = 0;
    if (walk) {
      const ad = Math.abs(diff);
      throttle = ad > k.turnInPlace ? c.turnThrottle : Math.max(c.minThrottle, Math.cos(ad));
      if (reverse) throttle = -throttle;
    }
    cmd.throttle = throttle;
    cmd.sprint = walk && !t && dist > c.sprintBeyond && throttle > 0 && Math.abs(diff) < k.sprintAlign
      && m.heat < sim.world.heat.max * c.sprintHeatShare;
  }

  /** Legs on the threat, the walk heading split into throttle and side step (as MechBrain.strafeTowards) */
  strafeTowards(cmd, threat, heading) {
    const m = this.mech;
    const diff = angleDiff(m.legYaw, threat);
    cmd.turn = clamp(-diff * this.cfg.turnGain, -1, 1);
    const rel = angleDiff(m.legYaw, heading);
    const fwd = Math.cos(rel), side = -Math.sin(rel);
    const scale = 1 / Math.max(Math.abs(fwd), Math.abs(side));
    cmd.throttle = fwd * scale;
    cmd.strafe = side * scale;
    cmd.sprint = false;
  }

  // ------------------------------------------------------------------ torso
  aim(sim, cmd, t, dt) {
    const m = this.mech;
    const def = m.def;
    // [C149 round 3] m the torso aims ahead of the target this tick (the lead of the projectile arm); leadTick = the tick it
    // belongs to (HunterBrain.aim has branches that never call this one: there fire() sees an old tick and holds nothing)
    this.leadDist = 0;
    this.leadTick = sim.tick;
    const lie = lieOf(sim, m);   // [C109] knocked down: the sim adds it to the pitch command
    if (t && this.visible && lie > 0 && this.pinSpot(sim, t)) {
      // [C109] the weak spot in the jaws over the cockpit (the holder stands: no lead)
      const dx = _spot.x - m.x, dz = _spot.z - m.z;
      this.wantYaw = wrapAngle(yawOf(dx, dz) + this.errYaw);
      this.wantPitch = Math.atan2(_spot.y - sim.rules.mech.eyeHeight - m.alt, Math.max(Math.sqrt(dx * dx + dz * dz), EPS))
        + this.errPitch - lie;
    } else if (t && this.visible) {
      let px = t.x, pz = t.z;
      const speed = this.shotSpeed();
      if (speed > 0 && this.diff.leadTarget > 0) {
        const lead = ((this.targetDist / speed) * this.diff.leadTarget) / dt;   // displacement per tick x ticks
        px += (t.x - t.prevX) * lead;
        pz += (t.z - t.prevZ) * lead;
        this.leadDist = Math.sqrt((px - t.x) * (px - t.x) + (pz - t.z) * (pz - t.z));   // [C149 round 3] fire() holds a hitscan arm
      }
      const dx = px - m.x, dz = pz - m.z;
      const horiz = Math.sqrt(dx * dx + dz * dz);
      this.wantYaw = wrapAngle(yawOf(dx, dz) + this.errYaw);
      // [C86 review] the eye + alt (a jetpack leap, a roof)
      this.wantPitch = Math.atan2(monsterAimY(sim, t) - sim.rules.mech.eyeHeight - m.alt, Math.max(horiz, this.cfg.aimMinDistance))
        + this.errPitch;
    } else {
      this.wantYaw = m.legYaw;
      this.wantPitch = 0;
    }
    const rate = this.diff.aimRateShare * dt;
    this.aimYaw = approachAngle(this.aimYaw, this.wantYaw, def.twistRate * rate);
    this.aimYaw = clampAngleAround(this.aimYaw, m.legYaw, twistLimit(sim, m));   // [C109] ±pin.twist while downed
    this.aimPitch = approach(this.aimPitch, clamp(this.wantPitch, -def.pitchDown, def.pitchUp), def.pitchRate * rate);
    cmd.aimYaw = this.aimYaw;
    cmd.aimPitch = this.aimPitch;
  }

  /** Reactor: speed while evading a boss, attack while cool, else even (x the difficulty's energyUse, as MechBrain) */
  energy(sim, cmd) {
    const presets = sim.world.energy.presets;
    const m = this.mech;
    let p = presets.balanced;
    if (this.evade) p = presets.speed;
    else if (this.visible && m.heat < sim.world.heat.max * this.cfg.energyAttackBelowHeat) p = presets.attack;
    const u = this.diff.energyUse;
    const e = cmd.energy;
    if (u >= 1) { e.shield = p.shield; e.weapons = p.weapons; e.move = p.move; return; }
    const sum = p.shield + p.weapons + p.move;
    const n = sum > 0 ? 1 / sum : 0;
    e.shield = EVEN + (p.shield * n - EVEN) * u;
    e.weapons = EVEN + (p.weapons * n - EVEN) * u;
    e.move = EVEN + (p.move * n - EVEN) * u;
  }

  /**
   * The torso is on the target (fire cone x fireConeShare). Pitch against the reachable pitch: a monster below the
   * mech's pitchDown counts as aimed at with the pitch at its limit (the shots still reach it from minRange on).
   * [C109] Knocked down: the mech's pitch carries pin.lie on top of the command (wantPitch is the command).
   */
  aimed(sim) {
    const m = this.mech;
    const cone = this.diff.fireCone * this.dcfg.fireConeShare;
    const want = clamp(this.wantPitch, -m.def.pitchDown, m.def.pitchUp);
    return Math.abs(angleDiff(m.legYaw + m.twist, this.wantYaw)) <= cone && Math.abs(m.pitch - lieOf(sim, m) - want) <= cone;
  }

  /** Lock-on weapons: a press with the crosshair on the target picks the monster nearest to it (lock.js) */
  lockOn(sim, cmd, t) {
    const m = this.mech;
    const lw = lockWeapon(m);
    if (!lw || !t || !this.visible || this.lockTimer > 0 || m.lockHeld || m.lockState !== LOCK.NONE) return;
    if (this.seeTime < this.diff.reactionTime + this.diff.lockDelay || this.targetDist > lw.lockRange || !this.aimed(sim)) return;
    cmd.lockTarget = true;
    cmd.lockIndex = -1;
    this.lockTimer = this.diff.lockRetrySeconds;
  }

  /**
   * A living monster within a melee weapon's reach (+ meleeSlack) in its cone in front of the torso (its centre: the rule
   * of stepMelee on monsters - [C150 round 4] back to it after the envelope of rounds 2-3, QA verify-c150-round3)
   */
  meleeInReach(sim, w) {
    const m = this.mech;
    const yaw = m.legYaw + m.twist;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const reach = w.reach + sim.rules.mech.radius + this.dcfg.meleeSlack;
    const list = sim.monsters.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      const dx = o.x - m.x, dz = o.z - m.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > reach + o.radius) continue;
      if (d < EPS || (dx * fx + dz * fz) / d >= w.meleeCos) return true;
    }
    return false;
  }

  fire(sim, cmd, t) {
    const m = this.mech;
    const d = this.diff;
    if (m.overheated) return;
    const ready = t && this.visible && this.seeTime >= d.reactionTime && this.aimed(sim);
    const heatCap = sim.world.heat.max * d.heatStopShare;
    for (let i = 0; i < m.arms.length; i++) {
      const arm = m.arms[i];
      const w = arm.weapon;
      if (!arm.alive || arm.reloadTimer > 0 || arm.mount.shieldRaise) continue;   // [C108] its trigger raises the shield
      if (w.kind === WEAPON_KIND.melee) {
        if (arm.swingHeld || arm.cooldown > 0 || !this.meleeInReach(sim, w)) continue;
      } else {
        if (!ready || this.targetDist > w.range) continue;
        // [C149 round 3] as MechBrain: a hitscan arm (sniper) hits where the torso points now - not while it leads the monster
        // for a projectile arm by more than the monster's radius (it would miss)
        if (this.leadTick === sim.tick && this.leadDist > 0 && isShotRay(w) && this.leadDist > t.radius) continue;
        if (w.lockTime > 0 && !(m.lockState === LOCK.LOCKED && isMonsterRef(m.lockTarget))) continue;
      }
      if (m.heat + w.heatPerShot + w.heatPerSec * this.cfg.laserHeatLookahead > heatCap) continue;
      cmd[arm.mount.trigger] = true;
    }
  }
}
