// STEEL MEN: Crew - targets of the test arena: static mech dummies, dummies moving along a path, and a turret that
// slowly shoots back. Every target has hit zones with HP (shape in TARGET_SHAPES, HP in balance); a destroyed
// target respawns after balance.targets.<kind>.respawn seconds.
// [C135] The game uses only the turret now: Practice's short-range tower (kind towerClose, data/arenas/practice.json).
// Dummies and movers stay for the test fixture modes.targets / data/arenas/targets.json (dev/sim-test.js etc.).

import { angleDiff, approachAngle, yawOf } from './math.js';
import { castSegment } from './raycast.js';
import { EV } from './events.js';
import { TEAM } from './world.js';

export function createTargets(world) {
  return world.arena.spawns.map((spawn, index) => {
    const t = {
      index,
      kind: spawn.kind,
      team: spawn.team,
      spawn,
      x: 0, z: 0, prevX: 0, prevZ: 0,
      yaw: 0, prevYaw: 0, cos: 1, sin: 0,          // body
      aimYaw: 0, prevAimYaw: 0, aimCos: 1, aimSin: 0, // turret head (zones with `turns`)
      alive: true,
      respawnTimer: 0,
      zoneHp: spawn.kind.zoneHp.slice(),
      pathIndex: 1,                                  // next path point (movers)
      fireCooldown: 0,                               // turret
      hitTick: -1,                                   // last tick it took a hit (view flash)
    };
    resetTarget(t);
    return t;
  });
}

function setYaw(t, yaw) { t.yaw = yaw; t.cos = Math.cos(yaw); t.sin = Math.sin(yaw); }
function setAimYaw(t, yaw) { t.aimYaw = yaw; t.aimCos = Math.cos(yaw); t.aimSin = Math.sin(yaw); }

export function resetTarget(t) {
  const s = t.spawn;
  t.x = t.prevX = s.x;
  t.z = t.prevZ = s.z;
  let yaw = s.yaw;
  if (s.path && s.path.length >= 4) yaw = yawOf(s.path[2] - s.path[0], s.path[3] - s.path[1]);
  setYaw(t, yaw); t.prevYaw = yaw;
  setAimYaw(t, yaw); t.prevAimYaw = yaw;
  t.alive = true;
  t.respawnTimer = 0;
  const hp = t.kind.zoneHp;
  for (let i = 0; i < hp.length; i++) t.zoneHp[i] = hp[i];
  t.pathIndex = 1;
  t.fireCooldown = t.kind.firstShotDelay;
  t.hitTick = -1;
}

function stepMover(t, dt) {
  const path = t.spawn.path;
  if (!path || path.length < 4) return;
  let step = t.kind.speed * dt;
  // walk along the path, possibly past several points in one tick
  for (let guard = 0; guard < 4 && step > 0; guard++) {
    const tx = path[t.pathIndex * 2];
    const tz = path[t.pathIndex * 2 + 1];
    const dx = tx - t.x;
    const dz = tz - t.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > 1e-6) setYaw(t, yawOf(dx, dz));
    if (d <= step) {
      t.x = tx; t.z = tz; step -= d;
      t.pathIndex = (t.pathIndex + 1) % (path.length / 2);
    } else {
      t.x += (dx / d) * step; t.z += (dz / d) * step; step = 0;
    }
  }
  setAimYaw(t, t.yaw);
}

// scratch
const muzzle = { x: 0, y: 0, z: 0 };

/** Nearest living mech of another team, or null */
function nearestEnemy(sim, t) {
  let best = null;
  let bestD = Infinity;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!m.alive || m.team === t.team) continue;
    if (m.cloaked === true && m.revealed !== true) continue;   // [C86] a cloaked mech (activeAbilities.js hiddenFrom)
    const dx = m.x - t.x, dz = m.z - t.z;
    const d = dx * dx + dz * dz;
    if (d < bestD) { bestD = d; best = m; }
  }
  return best;
}

function stepTurret(sim, t, dt) {
  const k = t.kind;
  const p = nearestEnemy(sim, t);
  const shape = k.shape;
  if (!p) return;
  const dx = p.x - t.x;
  const dz = p.z - t.z;
  const want = yawOf(dx, dz);
  setAimYaw(t, approachAngle(t.aimYaw, want, k.turnRate * dt));
  t.fireCooldown -= dt;
  if (t.fireCooldown > 0) return;
  if (dx * dx + dz * dz > k.range * k.range) return;
  if (Math.abs(angleDiff(t.aimYaw, want)) > k.aimTolerance) return;

  muzzle.x = t.x - t.aimSin * shape.muzzleForward;
  muzzle.y = shape.muzzleHeight;
  muzzle.z = t.z - t.aimCos * shape.muzzleForward;
  const chestY = sim.rules.mech.height * sim.rules.sim.turretAimHeight + p.alt;   // [C86] + its height (a jump, a roof)
  // line of sight to the mech's chest through the static world only
  const ax = p.x - muzzle.x, ay = chestY - muzzle.y, az = p.z - muzzle.z;
  const len = Math.sqrt(ax * ax + ay * ay + az * az);
  if (len < 1e-6) return;
  const keep = Math.max(0, len - sim.rules.mech.radius - sim.rules.sim.losClearance) / len;
  if (castSegment(sim, muzzle.x, muzzle.y, muzzle.z, muzzle.x + ax * keep, muzzle.y + ay * keep, muzzle.z + az * keep,
    TEAM.NONE, sim.scratchHit)) return;

  sim.fireProjectile(muzzle.x, muzzle.y, muzzle.z, ax, ay, az, k.weapon, t.team, -1);
  sim.events.push(EV.ENEMY_FIRE, t.index, 0, 0, muzzle.x, muzzle.y, muzzle.z);
  t.fireCooldown = k.weapon.fireInterval;
}

export function stepTargets(sim, dt) {
  const targets = sim.targets;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    t.prevX = t.x; t.prevZ = t.z; t.prevYaw = t.yaw; t.prevAimYaw = t.aimYaw;
    if (!t.alive) {
      t.respawnTimer -= dt;
      if (t.respawnTimer <= 0) {
        resetTarget(t);
        sim.events.push(EV.TARGET_RESPAWN, i);
      }
      continue;
    }
    if (t.kind.speed > 0 && t.spawn.path) stepMover(t, dt);
    else if (t.kind.weapon) stepTurret(sim, t, dt);
  }
}

/**
 * Damage to one zone; destroys the zone and, for a critical zone, the target. shooter = mech index.
 * Returns true when the target died.
 */
export function damageTarget(sim, t, zoneIndex, damage, shooter) {
  if (!t.alive || t.zoneHp[zoneIndex] <= 0) return false;
  t.hitTick = sim.tick;
  t.zoneHp[zoneIndex] -= damage;
  if (t.zoneHp[zoneIndex] > 0) return false;
  t.zoneHp[zoneIndex] = 0;
  sim.events.push(EV.ZONE_DESTROYED, t.index, zoneIndex);
  if (!t.kind.shape.zones[zoneIndex].critical) return false;
  t.alive = false;
  t.respawnTimer = t.kind.respawn;
  const e = sim.events.push(EV.TARGET_DESTROYED, t.index);
  if (e) e.d = shooter;
  return true;
}
