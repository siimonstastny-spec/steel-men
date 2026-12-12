// STEEL MEN: Crew - block C10: paints the cockpit instruments (block C4 content) into the screens atlas
// (cockpit/screens.js). Four screens, left to right:
//   heat   - vertical column, red zone, recovery mark, "overheat" warning
//   tri    - energy triangle: shield top, weapons bottom left, move bottom right; hollow knob = target split, dot = the
//            reactor's actual split; percentages of the actual split below
//   mid    - shield bar (capacity mark moves with the shield share) + the own mech schematic (part states)
//   radar  - heading-up (torso direction = up): mechs, missiles in flight, locked target; lock status line
// Each frame update() only compares rounded values with the cached ones; a screen whose values changed is marked dirty
// and repainted at most COCKPIT_SCREENS.redrawHz times per second (graphics tier). No allocation per frame.
// Block C32: the mask console's five screens (screens.mode 'mask', COCKPIT_MASK_SCREENS): weapons (missile dots + arm
// readouts), heat (wide bar + lock), tri (triangle left, percentages right), radar / mid round (the ears: content in
// the inscribed circle). Mode 'off' (HUD level light / clear: the glass HUD shows the instruments) paints nothing.
// Block C37: the capsule's four holo boards (screens.mode 'capsule', COCKPIT_CAPSULE_SCREENS), painted translucent with
// rounded corners: holoL = both arms (name, ammo / readiness pills), holoR = speedometer + heat / shield pills, holoRadar
// = radar, holoCamo = the cloak outline, dim (the simulation has no cloak, no jump charges: nothing invented). The
// energy split is shown by the capsule's 3D core; its drag area uses the core triangle (corners = the ring centres).
// Every update (all modes, also 'off') writes screens.readout for the 3D cockpit lights.
// Block C41: the Mercury shield console's four opaque screens (screens.mode 'shield', COCKPIT_SHIELD_SCREENS) with
// chamfered inner outlines: shL = both arms (label + charge beam with a bright head), shR = chevron speed ladder (km/h)
// + the legs / torso twist tape, shRadar = rhombus radar, shMech = the own mech parts by state. The energy split is
// shown by the console's 3D prism (drag area = its triangle). readout also gets the heat share and the arms' charge.
// Block C44: the Mars heavy console's CRTs + roller counter (screens.mode 'heavy', COCKPIT_HEAVY_SCREENS; drawn in
// cockpit/heavyScreens.js): square radar, mech parts + armour share, hammer readiness blocks, heat blocks, the counter
// digits (ammo of the arm with a magazine). The energy split is shown by the console's 3D triangle. readout gets the
// speed share (the Mars speed dial).

import { WEAPON_KIND } from '../../sim/world.js';
import { LOCK, lockWeapon } from '../../sim/lock.js';
// [C25] Defense on the radar: monsters (boss bigger), the building (square), open portals (rings), the locked monster
import { MONSTER_LOCK, VEHICLE_LOCK } from '../../sim/monsterRef.js';
import { VEHICLE_HUD } from '../../config.js';   // [C95] vehicle contacts on the radar
import { CONTACT_HUD } from '../../config.js';   // [C97] aircraft triangles, neutral contacts
import { hudWeaponName } from '../weaponLabel.js';
import { COCKPIT_CAMO_FIGURE,COCKPIT_CAPSULE, COCKPIT_HEAVY, COCKPIT_SHIELD, DEFENSE_HUD } from '../../config.js';
import { openPortalMask, portalIsOpen } from '../portalState.js';
import { isArmBroken, PART_STATE_BROKEN, weaponLostKey } from '../armState.js';   // [C60] Defense: broken arm != shot off
import { armorShare, camoFigurePath, litOf, missileReadout, shieldReadout, shieldTopOf } from './hudValues.js';
import {
  drawHeavyDigit, drawHeavyHammer, drawHeavyHeat, drawHeavyMech, drawHeavyRadar, heavyArms,
} from './heavyScreens.js';   // [C44]
import { drawEnergyIcon, energyIconPos, ENERGY_ICON_COUNT } from './energyIcons.js';   // [C81] corner icons

const LOCK_KEYS = ['arena.lock.none', 'arena.lock.search', 'arena.lock.locked'];
const SQRT3_2 = Math.sqrt(3) / 2;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const EVEN = 1 / 3;
const SCREEN = { heat: 0, tri: 1, mid: 2, radar: 3, weapons: 4, holoL: 5, holoR: 6, holoRadar: 7, holoCamo: 8,
  shL: 9, shR: 10, shRadar: 11, shMech: 12,   // [C41] shield screens
  hvRadar: 13, hvMech: 14, hvHammer: 15, hvHeat: 16, hvDigits: 17 };   // [C44] heavy screens (the digits together)
const SCREEN_COUNT = 18;

/**
 * [C41] Charge 0..1 of an arm (readiness: reload progress, 0 while overheated, the cooldown otherwise; 0 when lost) -
 * the same rule as armSignature's fill
 */
function armCharge(arm, overheated) {
  if (!arm.alive) return 0;
  const w = arm.weapon;
  if (arm.reloadTimer > 0) return 1 - arm.reloadTimer / w.reloadTime;
  if (overheated) return 0;
  return w.fireInterval > 0 ? 1 - Math.max(0, arm.cooldown) / w.fireInterval : 1;
}

/** [C37] Any screen dirty (no allocation) */
function anyDirty(d) {
  for (let i = 0; i < d.length; i++) if (d[i]) return true;
  return false;
}

/**
 * [C37] Core triangle of the capsule's drag area (a square, units of its side, y down): corners at the ring centres
 * `deg` (counterclockwise from the right) at `share` of the side from the centre: a = shield, b = weapons, c = move
 */
function coreGeometry(deg, share) {
  const px = (d) => 0.5 + share * Math.cos(d * DEG), py = (d) => 0.5 - share * Math.sin(d * DEG);
  const g = { aspect: 1, size: 1, ax: px(deg[0]), ay: py(deg[0]), bx: px(deg[1]), by: py(deg[1]), cx: px(deg[2]), cy: py(deg[2]), det: 0 };
  g.det = (g.by - g.cy) * (g.ax - g.cx) + (g.cx - g.bx) * (g.ay - g.cy);
  return g;
}

/**
 * Energy triangle geometry in a screen rect of aspect w / h, in units of the screen height (x from the left, y from
 * the top): square of `size` from `top`, left edge `left` (null = centred). Construction only.
 */
function triGeometry(aspect, size, top, left, hud) {
  const l = left ?? (aspect - size) / 2;
  const pad = (size * hud.trianglePad) / hud.triangleViewBox;
  const side = size - 2 * pad;
  const th = side * SQRT3_2;
  const t = top + (size - th) / 2;
  const g = { aspect, size, ax: l + size / 2, ay: t, bx: l + pad, by: t + th, cx: l + size - pad, cy: t + th, det: 0 };
  g.det = (g.by - g.cy) * (g.ax - g.cx) + (g.cx - g.bx) * (g.ay - g.cy);
  return g;
}
// radar signature mixing (change detection only; a collision just delays one repaint)
const SIG_X = 73856093, SIG_Y = 19349663, SIG_F = 83492791, SIG_MOD = 2147483647;

export class InstrumentPainter {
  /**
   * @param {object} screens  CockpitScreens
   * @param {(key: string) => string} t
   * @param {object} sim      ArenaSim (read only)
   * @param {object} hud      ARENA_HUD (heatRedZoneShare, triangle*, radar*, part thresholds)
   */
  constructor(screens, t, sim, hud) {
    this.screens = screens;
    this.cfg = screens.cfg;
    this.hud = hud;
    this.sim = sim;
    this.ctx = screens.ctx;
    this.text = {
      heat: t('arena.hud.heat'), overheat: t('arena.hud.overheat'), shield: t('arena.energy.shield'),
      weapons: t('arena.energy.weapons'), move: t('arena.energy.move'), lock: LOCK_KEYS.map((k) => t(k)),
      lost: t(weaponLostKey(sim.player)), reloading: t('arena.hud.reloading'),   // [C32] mask weapons screen; [C60 QA] broken
    };
    this.hasLock = lockWeapon(sim.player) !== null;
    const capCurve = sim.world.energy.shieldCapacity;
    // [C83] reactor shield top + the mech's full part / area shield; shieldOut = shieldReadout result (no allocation)
    // shieldDef: the def it was computed for - a TDM loadout change (reinforce.js applyChoice) swaps p.def: update() recomputes
    this.reactorTop = sim.world.shield.max * Math.max(capCurve[0], 1, capCurve[1]);
    this.shieldTop = shieldTopOf(this.reactorTop, sim.player);
    this.shieldDef = sim.player.def;
    this.shieldOut = { value: 0, max: 0 };

    // energy triangle in the tri screen, in units of the screen height (x from the left, y from the top)
    const c = this.cfg;
    const a = screens.atlas.tri;
    this.triPanel = triGeometry(a.w / a.h, c.triSize, c.triTop, null, hud);
    // [C32] mask profile: triangle left-aligned (percentages to its right), fonts per screen (heights differ)
    const mc = screens.maskCfg;
    this.mc = mc;
    this.triMask = null;
    this.maskFonts = {};
    if (mc) {
      const ma = screens.maskAtlas.tri;
      this.triMask = triGeometry(ma.w / ma.h, mc.triSize, (1 - mc.triSize) / 2, mc.pad, hud);
      for (const id of mc.order) {
        const r = screens.maskAtlas[id];
        const ref = mc.round.includes(id) ? r.h / 2 : r.h;   // round screens: sizes of the half disc
        const px = (share) => Math.max(1, Math.round(share * ref));
        this.maskFonts[id] = {
          font: `${px(mc.labelSize)}px ${c.font}`, bold: `bold ${px(mc.labelSize)}px ${c.font}`,
          value: `${px(mc.valueSize)}px ${c.font}`,
        };
      }
    }
    // [C37] capsule profile: holo board fonts (per board height), radar palette, the core's drag triangle, upper-case
    // labels (the Venus look), speed reference
    const cc = screens.capsuleCfg;
    this.cc = cc;
    this.capFonts = {};
    this.triCore = coreGeometry(COCKPIT_CAPSULE.coreArcDeg, COCKPIT_CAPSULE.coreTri);
    if (cc) {
      for (const id of cc.order) {
        const r = screens.capsuleAtlas[id];
        const px = (share) => Math.max(1, Math.round(share * r.h));
        this.capFonts[id] = {
          font: `600 ${px(cc.labelSize)}px ${cc.fontFamily}`, value: `600 ${px(cc.valueSize)}px ${cc.fontFamily}`,
          small: `600 ${px(cc.labelSize * 0.8)}px ${cc.fontFamily}`,
        };
      }
      this.holoPal = { ...this.cfg, radarRing: cc.radar.ringColor, radarMe: cc.radar.me };
      this.capCorner = cc.corner * screens.capsulePxPerU;
      const sr = screens.capsuleAtlas.holoR.h * cc.speed.r;   // speedometer radius (px)
      this.capSpeedFont = {
        value: `600 ${Math.max(1, Math.round(sr * cc.speed.value))}px ${cc.fontFamily}`,
        unit: `600 ${Math.max(1, Math.round(sr * cc.speed.unit))}px ${cc.fontFamily}`,
      };
      const k = screens.capsuleAtlas.holoCamo.h * cc.camo.scale;   // cloak figure: drawing units -> px
      this.camoK = k;
      this.camoDash = cc.camo.dash.map((x) => x * k);
    }
    // [C41] shield profile: fonts per screen height, the prism's drag triangle, the radar palette
    const sc = screens.shieldCfg;
    this.sc = sc;
    this.shFonts = {};
    this.triPrism = coreGeometry(COCKPIT_SHIELD.coreArcDeg, COCKPIT_SHIELD.coreTri);
    if (sc) {
      for (const id of sc.order) {
        const r = screens.shieldAtlas[id];
        const px = (share) => Math.max(1, Math.round(share * r.h));
        this.shFonts[id] = { font: `600 ${px(sc.labelSize)}px ${sc.fontFamily}`, value: `600 ${px(sc.valueSize)}px ${sc.fontFamily}` };
      }
      this.shPal = { ...this.cfg, radarRing: sc.radar.ring, radarMe: sc.radar.me, radarEnemy: sc.red, radarFriend: sc.light };
    }
    // [C44] heavy profile: fonts per screen height (one for the counter digits), the triangle's drag corners, the radar
    // palette, the scan line step of the tier, which arms the counter / hammer screen show
    const hc = screens.heavyCfg;
    this.hc = hc;
    this.hvFonts = {};
    this.hvDigitFont = '';
    this.hvScan = 0;
    this.hvArms = { counter: -1, hammer: -1 };
    this.squareClamp = false;    // [C44] radarPoint clamps to the square (heavy radar)
    this.triHeavy = coreGeometry(COCKPIT_HEAVY.coreArcDeg, COCKPIT_HEAVY.coreTri);
    if (hc) {
      for (const id of hc.order) {
        const r = screens.heavyAtlas[id];
        const px = (share) => Math.max(1, Math.round(share * r.h));
        this.hvFonts[id] = { font: `600 ${px(hc.labelSize)}px ${hc.fontFamily}`, value: `600 ${px(hc.valueSize)}px ${hc.fontFamily}` };
      }
      const dr = screens.heavyAtlas[hc.digits[0]];
      this.hvDigitFont = `600 ${Math.max(1, Math.round(hc.digit.size * dr.h))}px ${hc.fontFamily}`;
      this.hvScan = hc.scanlines[screens.tier] ?? 0;
      this.hvPal = { ...this.cfg, radarRing: hc.radar.ring, radarMe: hc.radar.me, radarEnemy: hc.radar.enemy, radarFriend: hc.light };
    }
    const up = (s) => String(s).toLocaleUpperCase();
    this.textUp = {
      heat: up(this.text.heat), overheat: up(this.text.overheat), shield: up(this.text.shield),
      lost: up(this.text.lost), reloading: up(this.text.reloading), kmh: t('arena.glass.kmh'),
      legsTorso: up(t('arena.glass.legsTorso')),   // [C41]
      armor: up(t('arena.glass.armor')),           // [C44]
    };
    this.applyTri(this.triPanel);
    this.mode = '';
    this.modeVersion = -1;
    this.missiles = { ready: 0, total: 0, missiles: false };
    this.armSig = new Int32Array(sim.player.arms.length);
    this.armLabels = sim.player.arms.map((arm) => hudWeaponName(arm.weapon, 'console'));   // [C70] part name
    this.armLabelsUp = this.armLabels.map(up);   // [C37] holo boards
    this.bary = { s: EVEN, w: EVEN, m: EVEN };
    this.iconPt = { x: 0, y: 0 };   // [C81] corner icon centre (drawTri)

    // schematic: part boxes, front view (x right, y up) - bounds of the own mech
    const parts = sim.player.def.parts;
    let minX = Infinity, maxX = -Infinity, maxY = 0;
    for (const p of parts) {
      minX = Math.min(minX, p.box[0]); maxX = Math.max(maxX, p.box[3]); maxY = Math.max(maxY, p.box[4]);
    }
    this.schem = { minX, maxX, maxY };
    this.partState = new Int8Array(parts.length).fill(-1);

    // fonts: every atlas rect has the same height, so the sizes are fixed for the painter's lifetime
    const px = (share) => Math.max(1, Math.round(share * a.h));
    this.font = `${px(c.labelSize)}px ${c.font}`;
    this.fontBold = `bold ${px(c.labelSize)}px ${c.font}`;
    this.fontValue = `${px(c.valueSize)}px ${c.font}`;

    this.rhombus = false;        // [C41] radarPoint clamps to the rhombus (shield radar)
    this.padX = 0; this.padY = 0;   // [C41] content margins of the shield screen being drawn
    this.dirty = new Uint8Array(SCREEN_COUNT);
    this.lastDraw = -Infinity;
    this.reset();
  }

  /** [C32] Triangle geometry g (panel or mask) becomes the one drawn / hit-tested */
  applyTri(g) {
    this.triAspect = g.aspect;
    this.triS = g.size;
    this.ax = g.ax; this.ay = g.ay; this.bx = g.bx; this.by = g.by; this.cx = g.cx; this.cy = g.cy; this.det = g.det;
  }

  /** Forget cached values (new round): everything repaints */
  /** [C67] The own mech came back in another loadout (team deathmatch): weapon labels of its arms again, redrawn */
  refreshArmLabels(sim) {
    this.armLabels = sim.player.arms.map((arm) => hudWeaponName(arm.weapon, 'console'));
    this.armLabelsUp = this.armLabels.map((s) => String(s).toLocaleUpperCase());   // as the constructor's up()
    if (this.armSig.length !== sim.player.arms.length) this.armSig = new Int32Array(sim.player.arms.length);
    this.armSig.fill(-1);
    this.dirty.fill(1);
  }

  reset() {
    this.v = { heat: -1, hot: null, kx: -1, ky: -1, dx: -1, dy: -1, ps: -1, pw: -1, pm: -1, sh: -1, cap: -1,
      radar: -1, lock: -1, lockFill: -1, mready: -1, mtotal: -1, kmh: -1, twist: 1e9, hvAmmo: -2, armor: -1 };   // [C44] hvAmmo, armor
    this.partState.fill(-1);
    this.armSig.fill(-1);
    this.dirty.fill(1);
    this.lastDraw = -Infinity;
  }

  /**
   * Barycentric split (shield, weapons, move) of a point given in shares of the tri screen (nx right, ny down),
   * clamped into the triangle, snapped to the even split nearby -> this.bary
   */
  barycentric(nx, ny) {
    const x = nx * this.triAspect, y = ny;
    let s = ((this.by - this.cy) * (x - this.cx) + (this.cx - this.bx) * (y - this.cy)) / this.det;
    let w = ((this.cy - this.ay) * (x - this.cx) + (this.ax - this.cx) * (y - this.cy)) / this.det;
    let m = 1 - s - w;
    s = Math.max(0, s); w = Math.max(0, w); m = Math.max(0, m);
    const sum = s + w + m || 1;
    s /= sum; w /= sum; m /= sum;
    const snap = this.hud.triangleSnap;
    if (Math.abs(s - EVEN) < snap && Math.abs(w - EVEN) < snap && Math.abs(m - EVEN) < snap) { s = EVEN; w = EVEN; m = EVEN; }
    const b = this.bary;
    b.s = s; b.w = w; b.m = m;
    return b;
  }

  /**
   * @param {number} torsoYaw  view yaw (world; radar heading)
   * @param {{ shield: number, weapons: number, move: number }} target  energy split target
   * @param {number} now       ms (performance.now): the repaint rate limit
   */
  update(torsoYaw, target, now) {
    const scr = this.screens;
    if (scr.modeVersion !== this.modeVersion) {   // [C32] the console switched profile: everything repaints
      this.modeVersion = scr.modeVersion;
      this.mode = scr.mode;
      this.applyTri(this.mode === 'mask' && this.triMask ? this.triMask : this.mode === 'capsule' ? this.triCore
        : this.mode === 'shield' ? this.triPrism : this.mode === 'heavy' ? this.triHeavy : this.triPanel);   // [C41] prism, [C44] triangle
      this.dirty.fill(1);
    }
    const sim = this.sim;
    const p = sim.player;
    // [C37] values for the 3D cockpit lights (Venus ear gauges, energy core; [C41] Mercury slats, prism, mask dots), in
    // every mode
    const rd = scr.readout;
    if (p.def !== this.shieldDef) { this.shieldDef = p.def; this.shieldTop = shieldTopOf(this.reactorTop, p); }   // [C83]
    const so = shieldReadout(p, this.shieldOut);   // [C83] reactor + part + own area shield
    if (rd) {
      rd.shield = so.value / this.shieldTop;
      rd.energyShield = p.energy.shield; rd.energyWeapons = p.energy.weapons; rd.energyMove = p.energy.move;
      rd.heat = p.heat / sim.world.heat.max;
      rd.speed = p.def.sprintSpeed > 0 ? Math.min(1, Math.abs(p.speed) / p.def.sprintSpeed) : 0;   // [C44]
      const ch = rd.armCharge;
      if (ch) {
        ch[0] = 0; ch[1] = 0;
        for (let i = 0; i < p.arms.length; i++) {
          const mi = p.arms[i].mount.index;
          if (mi >= 0 && mi < ch.length) ch[mi] = armCharge(p.arms[i], p.overheated);
        }
      }
    }
    if (this.mode === 'off') return;              // [C32] no console: the glass HUD shows the instruments
    const hud = this.hud;
    const v = this.v;
    const PERCENT = hud.percent;
    const d = this.dirty;

    // heat
    const heat = Math.round((p.heat / sim.world.heat.max) * PERCENT);
    if (heat !== v.heat || p.overheated !== v.hot) { v.heat = heat; v.hot = p.overheated; d[SCREEN.heat] = 1; }

    // energy (positions quantised to the HUD step share of the triangle)
    const q = PERCENT / hud.triangleStep;
    const kx = Math.round(target.shield * q), ky = Math.round(target.weapons * q);
    const en = p.energy;
    const dx = Math.round(en.shield * q), dy = Math.round(en.weapons * q);
    const ps = Math.round(en.shield * PERCENT), pw = Math.round(en.weapons * PERCENT), pm = Math.round(en.move * PERCENT);
    if (kx !== v.kx || ky !== v.ky || dx !== v.dx || dy !== v.dy || ps !== v.ps || pw !== v.pw || pm !== v.pm) {
      v.kx = kx; v.ky = ky; v.dx = dx; v.dy = dy; v.ps = ps; v.pw = pw; v.pm = pm;
      d[SCREEN.tri] = 1;
    }

    // shield + schematic
    const sh = Math.round((so.value / this.shieldTop) * PERCENT);
    const cap = Math.round((so.max / this.shieldTop) * PERCENT);
    if (sh !== v.sh || cap !== v.cap) { v.sh = sh; v.cap = cap; d[SCREEN.mid] = 1; }
    const parts = p.def.parts;
    for (let i = 0; i < parts.length; i++) {
      const st = this.partStateOf(p, i);
      if (st !== this.partState[i]) { this.partState[i] = st; d[SCREEN.mid] = 1; }
    }

    // radar + lock
    const sig = this.radarSignature(torsoYaw);
    if (sig !== v.radar) { v.radar = sig; d[SCREEN.radar] = 1; }
    if (this.hasLock) {
      const st = p.lockState;
      const w = lockWeapon(p);
      const f = w && st !== LOCK.NONE ? Math.round((p.lockProgress / w.lockTime) * PERCENT) : 0;
      if (st !== v.lock || f !== v.lockFill) { v.lock = st; v.lockFill = f; d[SCREEN.radar] = 1; d[SCREEN.heat] = 1; }
    }

    const mask = this.mode === 'mask';
    const capsule = this.mode === 'capsule';   // [C37]
    const shield = this.mode === 'shield';     // [C41]
    const heavy = this.mode === 'heavy';       // [C44]
    if (mask) {   // [C32] weapons screen: ready missiles + per arm state / ammo / readiness (quantised)
      const m = missileReadout(p, this.missiles);
      if (m.ready !== v.mready || m.total !== v.mtotal) { v.mready = m.ready; v.mtotal = m.total; d[SCREEN.weapons] = 1; }
    }
    if (mask || capsule || shield || heavy) {
      for (let i = 0; i < p.arms.length; i++) {
        const sig = this.armSignature(p.arms[i], p.overheated);
        if (sig !== this.armSig[i]) { this.armSig[i] = sig; d[SCREEN.weapons] = 1; }
      }
    }
    if (capsule) {   // [C37] holo boards: arms (weapons), speed + heat + shield, radar; the tri / mid / lock rows are not shown
      const kmh = Math.round(Math.abs(p.speed) * this.cc.kmhPerMs);
      if (kmh !== v.kmh) { v.kmh = kmh; d[SCREEN.holoR] = 1; }
      if (d[SCREEN.weapons]) d[SCREEN.holoL] = 1;
      if (d[SCREEN.heat] || d[SCREEN.mid]) d[SCREEN.holoR] = 1;
      if (d[SCREEN.radar]) d[SCREEN.holoRadar] = 1;
      d[SCREEN.heat] = d[SCREEN.tri] = d[SCREEN.mid] = d[SCREEN.radar] = d[SCREEN.weapons] = 0;
    }
    if (shield) {   // [C41] arms, speed + twist, radar, mech parts; heat / tri / lock rows are shown by the 3D cockpit / glass
      const kmh = Math.round(Math.abs(p.speed) * this.sc.kmhPerMs);
      const tw = p.def.twistMax > 0 ? Math.round((p.twist / p.def.twistMax) * this.sc.twist.steps) : 0;
      if (kmh !== v.kmh || tw !== v.twist) { v.kmh = kmh; v.twist = tw; d[SCREEN.shR] = 1; }
      if (d[SCREEN.weapons]) d[SCREEN.shL] = 1;
      if (d[SCREEN.radar]) d[SCREEN.shRadar] = 1;
      if (d[SCREEN.mid]) d[SCREEN.shMech] = 1;
      d[SCREEN.heat] = d[SCREEN.tri] = d[SCREEN.mid] = d[SCREEN.radar] = d[SCREEN.weapons] = 0;
    }
    if (heavy) {   // [C44] radar, mech + armour, hammer blocks, heat blocks, counter; tri / lock rows are the 3D cockpit's / glass'
      const ha = heavyArms(p, this.hvArms);
      const ca = ha.counter >= 0 ? p.arms[ha.counter] : null;
      const ammo = ca && ca.alive ? ca.ammo : -1;
      if (ammo !== v.hvAmmo) { v.hvAmmo = ammo; d[SCREEN.hvDigits] = 1; }
      const ar = Math.round(armorShare(p) * PERCENT);
      if (ar !== v.armor) { v.armor = ar; d[SCREEN.hvMech] = 1; }
      if (d[SCREEN.weapons]) d[SCREEN.hvHammer] = 1;
      if (d[SCREEN.heat]) d[SCREEN.hvHeat] = 1;
      if (d[SCREEN.radar]) d[SCREEN.hvRadar] = 1;
      if (d[SCREEN.mid]) d[SCREEN.hvMech] = 1;
      d[SCREEN.heat] = d[SCREEN.tri] = d[SCREEN.mid] = d[SCREEN.radar] = d[SCREEN.weapons] = 0;
    }

    if (!anyDirty(d) || now - this.lastDraw < scr.redrawMs) return;
    this.lastDraw = now;
    if (heavy) {   // [C44]
      const a = scr.heavyAtlas, hc = this.hc;
      if (d[SCREEN.hvRadar]) drawHeavyRadar(this, a.hvRadar, torsoYaw);
      if (d[SCREEN.hvMech]) drawHeavyMech(this, a.hvMech);
      if (d[SCREEN.hvHammer]) drawHeavyHammer(this, a.hvHammer);
      if (d[SCREEN.hvHeat]) drawHeavyHeat(this, a.hvHeat);
      if (d[SCREEN.hvDigits]) for (let i = 0; i < hc.digits.length; i++) drawHeavyDigit(this, a[hc.digits[i]], i);
    } else if (shield) {   // [C41]
      const a = scr.shieldAtlas;
      if (d[SCREEN.shL]) this.drawShieldArms(a.shL);
      if (d[SCREEN.shR]) this.drawShieldSpeed(a.shR);
      if (d[SCREEN.shRadar]) this.drawShieldRadar(a.shRadar, torsoYaw);
      if (d[SCREEN.shMech]) this.drawShieldMech(a.shMech);
    } else if (capsule) {
      const a = scr.capsuleAtlas;
      if (d[SCREEN.holoL]) this.drawHoloArms(a.holoL);
      if (d[SCREEN.holoR]) this.drawHoloSpeed(a.holoR);
      if (d[SCREEN.holoRadar]) this.drawHoloRadar(a.holoRadar, torsoYaw);
      if (d[SCREEN.holoCamo]) this.drawHoloCamo(a.holoCamo);
    } else if (mask) {
      const a = scr.maskAtlas;
      if (d[SCREEN.weapons]) this.drawMaskWeapons(a.weapons);
      if (d[SCREEN.heat]) this.drawMaskHeat(a.heat);
      if (d[SCREEN.tri]) this.drawTri(a.tri, target, true);
      if (d[SCREEN.mid]) this.drawMaskMid(a.mid);
      if (d[SCREEN.radar]) this.drawMaskRadar(a.radar, torsoYaw);
    } else {
      if (d[SCREEN.heat]) this.drawHeat(scr.atlas.heat);
      if (d[SCREEN.tri]) this.drawTri(scr.atlas.tri, target, false);
      if (d[SCREEN.mid]) this.drawMid(scr.atlas.mid);
      if (d[SCREEN.radar]) this.drawRadar(scr.atlas.radar, torsoYaw);
    }
    d.fill(0);
    scr.markDrawn();
  }

  /**
   * [C32] Integer signature of what the weapons screen shows for an arm: state (0 ready, 1 reloading, 2 overheated,
   * 3 lost), ammo, readiness in hud.lockRingSteps steps
   */
  armSignature(arm, overheated) {
    if (!arm.alive) return 3;
    const w = arm.weapon;
    const steps = this.hud.lockRingSteps;
    let state = 0, fill = 1;
    if (arm.reloadTimer > 0) { state = 1; fill = 1 - arm.reloadTimer / w.reloadTime; }
    else if (overheated) { state = 2; fill = 0; }
    else if (w.fireInterval > 0) fill = 1 - Math.max(0, arm.cooldown) / w.fireInterval;
    const ammo = w.magazine > 0 ? arm.ammo + 1 : 0;
    return state + 4 * (Math.round(fill * steps) + (steps + 1) * ammo);
  }

  partStateOf(p, i) {
    if (p.armsBreak === true && isArmBroken(p, i)) return PART_STATE_BROKEN;   // [C60] kept on, not working
    const share = p.partHp[i] / p.def.parts[i].hp;
    return share <= 0 ? 3 : share < this.hud.partCriticalBelow ? 2 : share < this.hud.partDamagedBelow ? 1 : 0;
  }

  /** Integer signature of everything the radar shows (quantised to the radar step) */
  radarSignature(torsoYaw) {
    const sim = this.sim;
    const p = sim.player;
    const hud = this.hud;
    // disc radius of the profile shown ([C32] the mask's round radar is bigger than the panel's)
    const scr = this.screens;
    const mr = scr.mode === 'mask' ? scr.maskAtlas.radar : null;
    const discR = mr ? (Math.min(mr.w, mr.h) / 2) * this.mc.roundDisc * this.mc.radarEar.r
      : scr.mode === 'capsule' ? scr.capsuleAtlas.holoRadar.h * this.cc.radar.r   // [C37]
        : scr.mode === 'shield' ? scr.shieldAtlas.shRadar.h * this.sc.radar.r       // [C41]
          : scr.mode === 'heavy' ? scr.heavyAtlas.hvRadar.h * this.hc.radar.r       // [C44]
            : scr.atlas.radar.h * this.cfg.radarDiscShare / 2;
    const scale = 1 / (hud.radarRangeM * hud.radarStepPx) * discR;
    const cos = Math.cos(torsoYaw), sin = Math.sin(torsoYaw);
    const locked = p.lockState !== LOCK.NONE ? p.lockTarget : -1;
    let sig = 0;
    for (let i = 0; i < sim.mechs.length; i++) {
      if (i === sim.playerIndex) continue;
      const o = sim.mechs[i];
      if (!o.alive) continue;
      const dx = o.x - p.x, dz = o.z - p.z;
      const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
      sig = (sig + (rx * SIG_X) ^ (fy * SIG_Y) ^ ((i + 1) * SIG_F) ^ (i === locked ? SIG_F : 0)) % SIG_MOD;
    }
    const pool = sim.projectiles;
    for (let i = 0; i < pool.count; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      const dx = pr.x - p.x, dz = pr.z - p.z;
      const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
      sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y)) + pr.team) % SIG_MOD;
    }
    // [C25] monsters, the building and the portals turn / move with the own mech too
    const mons = sim.monsters;
    if (mons) {
      const list = mons.list;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (!o.alive) continue;
        const dx = o.x - p.x, dz = o.z - p.z;
        const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
        sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y) ^ ((i + 1) * SIG_F)) + (o.id + MONSTER_LOCK === locked ? SIG_F : 0)) % SIG_MOD;
      }
      const c = sim.core;
      if (c) {
        const dx = c.x - p.x, dz = c.z - p.z;
        const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
        sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y)) + (c.alive ? 1 : 2)) % SIG_MOD;
      }
      const portals = sim.world.defense?.portals;   // only open portals are shown
      if (portals) sig = (sig + (openPortalMask(sim, portals.length) + 1) * SIG_F) % SIG_MOD;
    }
    const veh = sim.vehicles;   // [C95] campaign vehicles
    if (veh) {
      for (let i = 0; i < veh.list.length; i++) {
        const o = veh.list[i];
        if (!o.alive || o.offstage) continue;
        const dx = o.x - p.x, dz = o.z - p.z;
        const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
        sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y) ^ ((i + 1) * SIG_F)) + (VEHICLE_LOCK + i === locked ? SIG_F : 0) + o.team) % SIG_MOD;
      }
    }
    return sig;
  }

  // ------------------------------------------------------------------------------------------------ drawing helpers

  /** Clears screen rect r and draws its frame ([C32] round = a circle inscribed in the rect, the ear hides the corners) */
  begin(r, round = false) {
    const ctx = this.ctx;
    const c = this.cfg;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.fillStyle = c.background;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = c.frame;
    ctx.lineWidth = Math.max(1, c.lineWidth * r.h);
    if (round) {
      ctx.beginPath();
      ctx.arc(r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h) / 2 - ctx.lineWidth / 2, 0, TAU);
      ctx.stroke();
    } else {
      ctx.strokeRect(r.x + ctx.lineWidth / 2, r.y + ctx.lineWidth / 2, r.w - ctx.lineWidth, r.h - ctx.lineWidth);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }

  end() { this.ctx.restore(); }

  label(text, x, y, font, color, maxW) {
    const ctx = this.ctx;
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, maxW);
  }

  /** Horizontal bar: fill share 0..1, optional mark share (or -1) */
  bar(x, y, w, h, share, color, mark, markColor) {
    const ctx = this.ctx;
    ctx.fillStyle = this.cfg.triFace;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w * Math.max(0, Math.min(1, share)), h);
    if (mark >= 0) {
      ctx.fillStyle = markColor;
      ctx.fillRect(x + w * Math.min(1, mark) - 1, y - 1, 2, h + 2);
    }
  }

  dot(x, y, r, color) {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }

  // ------------------------------------------------------------------------------------------------ screens

  drawHeat(r) {
    const c = this.cfg, hud = this.hud, ctx = this.ctx, v = this.v;
    const sim = this.sim;
    this.begin(r);
    const pad = c.pad * r.h;
    this.label(this.text.heat, r.x + r.w / 2, r.y + pad + c.labelSize * r.h / 2, this.font, c.dim, r.w - pad);
    const colW = r.w * c.heatColumnShare;
    const x = r.x + (r.w - colW) / 2;
    const top = r.y + c.heatColumnTop * r.h;
    const bottom = r.y + r.h - c.heatColumnBottom * r.h;
    const h = bottom - top;
    ctx.fillStyle = c.triFace;
    ctx.fillRect(x, top, colW, h);
    ctx.fillStyle = c.heatRed;
    ctx.fillRect(x, top, colW, h * (1 - hud.heatRedZoneShare));
    const share = Math.min(1, v.heat / hud.percent);
    ctx.fillStyle = v.hot ? c.heatHot : c.heatFill;
    ctx.fillRect(x, bottom - h * share, colW, h * share);
    ctx.fillStyle = c.heatMark;
    const markY = bottom - h * (sim.world.heat.recoverBelow / sim.world.heat.max);
    ctx.fillRect(x - colW * 0.2, markY, colW * 1.4, Math.max(1, c.lineWidth * r.h));
    if (v.hot) {
      this.label(this.text.overheat, r.x + r.w / 2, bottom + (r.y + r.h - bottom) / 2, this.fontBold, c.warn, r.w - pad);
    }
    this.end();
  }

  drawTri(r, target, mask) {
    const c = this.cfg, ctx = this.ctx, v = this.v;
    this.begin(r, false);
    const H = r.h;
    const X = (x) => r.x + x * H, Y = (y) => r.y + y * H;
    ctx.fillStyle = c.triFace;
    ctx.strokeStyle = c.triEdge;
    ctx.lineWidth = Math.max(1, c.lineWidth * H);
    ctx.beginPath();
    ctx.moveTo(X(this.ax), Y(this.ay));
    ctx.lineTo(X(this.bx), Y(this.by));
    ctx.lineTo(X(this.cx), Y(this.cy));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    const mx = (this.ax + this.bx + this.cx) / 3, my = (this.ay + this.by + this.cy) / 3;
    ctx.strokeStyle = c.triAxis;
    ctx.beginPath();
    ctx.moveTo(X(mx), Y(my)); ctx.lineTo(X(this.ax), Y(this.ay));
    ctx.moveTo(X(mx), Y(my)); ctx.lineTo(X(this.bx), Y(this.by));
    ctx.moveTo(X(mx), Y(my)); ctx.lineTo(X(this.cx), Y(this.cy));
    ctx.stroke();
    // [C81] shield / arm / leg by the corners a / b / c (energyIcons.js), under the dot / knob
    const I = mask ? this.mc.triIcon : c.triIcon, ip = this.iconPt;
    const isz = I.size * H, idist = I.gap * H + isz / 2;
    for (let i = 0; i < ENERGY_ICON_COUNT; i++) {
      energyIconPos(X(i === 0 ? this.ax : i === 1 ? this.bx : this.cx), Y(i === 0 ? this.ay : i === 1 ? this.by : this.cy),
        I.deg[i], idist, ip);
      drawEnergyIcon(ctx, i, ip.x, ip.y, isz, c.text, I.line);
    }
    // actual split (dot) and target (hollow knob)
    const en = this.sim.player.energy;
    const knobR = (this.hud.triangleKnobR / this.hud.triangleViewBox) * this.triS * H;
    this.dot(this.splitX(X, en.shield, en.weapons, en.move), this.splitY(Y, en.shield, en.weapons, en.move), knobR / 2, c.triDot);
    ctx.strokeStyle = c.triKnob;
    ctx.lineWidth = Math.max(1, 2 * c.lineWidth * H);
    ctx.beginPath();
    ctx.arc(this.splitX(X, target.shield, target.weapons, target.move),
      this.splitY(Y, target.shield, target.weapons, target.move), knobR, 0, TAU);
    ctx.stroke();
    if (mask) {   // [C32] mask: three rows "name  NN %" to the right of the triangle
      const f = this.maskFonts.tri;
      const x0 = r.x + (this.cx + this.mc.pad) * H;
      const colW = r.x + r.w - x0 - this.mc.pad * H;
      const rowH = H / 3;
      const y0 = r.y + rowH * 0.5, y1 = r.y + rowH * 1.5, y2 = r.y + rowH * 2.5;
      ctx.textAlign = 'left';
      // [C46] keep a gap between name and value ("Zbraně 33 %", not "Zbraně33 %")
      const gap = colW * this.mc.triGapShare;
      const nw = colW * this.mc.triNameShare - gap, vw = colW * this.mc.triValueShare - gap;
      this.label(this.text.shield, x0, y0, f.font, c.dim, nw);
      this.label(this.text.weapons, x0, y1, f.font, c.dim, nw);
      this.label(this.text.move, x0, y2, f.font, c.dim, nw);
      ctx.textAlign = 'right';
      this.label(`${v.ps} %`, x0 + colW, y0, f.value, c.text, vw);
      this.label(`${v.pw} %`, x0 + colW, y1, f.value, c.text, vw);
      this.label(`${v.pm} %`, x0 + colW, y2, f.value, c.text, vw);
      this.end();
      return;
    }
    // percentages: shield (left), weapons (middle), move (right) of the actual split
    const rowY = r.y + (c.triTop + c.triSize) * H;
    const restH = r.y + H - rowY;
    const colW = r.w / 3;
    const nameY = rowY + restH * 0.3, pctY = rowY + restH * 0.7;
    this.label(this.text.shield, r.x + colW * 0.5, nameY, this.font, c.dim, colW);
    this.label(this.text.weapons, r.x + colW * 1.5, nameY, this.font, c.dim, colW);
    this.label(this.text.move, r.x + colW * 2.5, nameY, this.font, c.dim, colW);
    this.label(`${v.ps} %`, r.x + colW * 0.5, pctY, this.fontValue, c.text, colW);
    this.label(`${v.pw} %`, r.x + colW * 1.5, pctY, this.fontValue, c.text, colW);
    this.label(`${v.pm} %`, r.x + colW * 2.5, pctY, this.fontValue, c.text, colW);
    this.end();
  }

  splitX(X, s, w, m) { return X(s * this.ax + w * this.bx + m * this.cx); }
  splitY(Y, s, w, m) { return Y(s * this.ay + w * this.by + m * this.cy); }

  drawMid(r) {
    const c = this.cfg, v = this.v, hud = this.hud;
    this.begin(r);
    const pad = c.pad * r.h;
    this.label(this.text.shield, r.x + r.w / 2, r.y + pad + c.labelSize * r.h / 2, this.font, c.dim, r.w - pad);
    const barY = r.y + pad + c.labelSize * r.h + pad * 0.5;
    this.bar(r.x + pad, barY, r.w - 2 * pad, c.barHeight * r.h, v.sh / hud.percent, c.shieldFill, v.cap / hud.percent,
      c.shieldCap);
    // schematic below: fitted into the remaining area, front view
    const top = r.y + c.schematicTop * r.h;
    this.drawSchematic(r.x + c.schematicPad * r.w, top, r.w - 2 * c.schematicPad * r.w, r.y + r.h - top - c.schematicPad * r.h);
    this.end();
  }

  /** Own mech schematic (front view, part states) fitted into the area x, y, w, h (canvas px) */
  drawSchematic(x, y, areaW, areaH) {
    const c = this.cfg, ctx = this.ctx;
    const sm = this.schem;
    const k = Math.min(areaW / (sm.maxX - sm.minX), areaH / sm.maxY);
    const x0 = x + (areaW - (sm.maxX - sm.minX) * k) / 2;
    const y0 = y + (areaH - sm.maxY * k) / 2;
    const parts = this.sim.player.def.parts;
    for (let i = 0; i < parts.length; i++) {
      const b = parts[i].box;
      const st = this.partState[i];
      ctx.fillStyle = st === PART_STATE_BROKEN ? DEFENSE_HUD.service.armBrokenColor   // [C60]
        : c.partColors[Math.max(0, st)];
      ctx.fillRect(x0 + (b[0] - sm.minX) * k, y0 + (sm.maxY - b[4]) * k,
        Math.max(1, (b[3] - b[0]) * k - 1), Math.max(1, (b[4] - b[1]) * k - 1));
    }
  }

  drawRadar(r, torsoYaw) {
    const c = this.cfg, hud = this.hud;
    this.begin(r);
    const R = (r.h * c.radarDiscShare) / 2;
    this.drawRadarDisc(r.x + r.w / 2, r.y + c.pad * r.h + R, R, r.h, torsoYaw);
    if (this.hasLock) {
      const st = this.v.lock;
      const color = st === LOCK.LOCKED ? c.lockOn : st === LOCK.NONE ? c.dim : c.lockSearch;
      const rowY = r.y + c.lockRowTop * r.h;
      const pad = c.pad * r.h;
      this.label(this.text.lock[st] ?? '', r.x + r.w * 0.3, rowY, st === LOCK.LOCKED ? this.fontBold : this.font, color,
        r.w * 0.55);
      this.bar(r.x + r.w * 0.6, rowY - c.barHeight * r.h / 2, r.w * 0.4 - pad, c.barHeight * r.h,
        this.v.lockFill / hud.percent, color, -1, null);
    }
    this.end();
  }

  // ------------------------------------------------------------------------------------------------ [C32] mask screens

  /** Weapons MFD: a row of missile dots (ready lit) over the arms' names with ammo / state and readiness bars */
  drawMaskWeapons(r) {
    const c = this.cfg, mc = this.mc, f = this.maskFonts.weapons;
    const p = this.sim.player;
    const H = r.h, pad = mc.pad * H;
    this.begin(r, false);
    const m = this.missiles;
    const n = Math.min(m.total, mc.missileDots);
    if (n > 0) {
      const lit = m.total > n ? Math.round((m.ready / m.total) * n) : m.ready;
      const dr = mc.dotShare * H;
      const step = Math.min((r.w - 2 * pad) / n, dr * mc.dotStep);
      const x0 = r.x + r.w / 2 - (step * (n - 1)) / 2;
      const y = r.y + pad + dr;
      for (let i = 0; i < n; i++) this.dot(x0 + i * step, y, dr, i < lit ? c.shieldFill : c.triFace);
    }
    // one column per mount (the left arm on the left; an empty mount leaves its column empty)
    const arms = p.arms;
    const steps = this.hud.lockRingSteps;
    const colW = (r.w - 2 * pad) / Math.max(1, p.def.mounts.length);
    const nameY = r.y + H * mc.armNameY, barY = r.y + H * mc.armBarY;
    for (let i = 0; i < arms.length; i++) {
      const arm = arms[i];
      const sig = this.armSig[i];
      const state = sig % 4;
      const x = r.x + pad + colW * (arm.mount.index + 0.5);
      const w = arm.weapon;
      const text = state === 3 ? this.text.lost : state === 1 ? this.text.reloading : state === 2 ? this.text.overheat
        : w.magazine > 0 ? `${this.armLabels[i]} ${arm.ammo}` : this.armLabels[i];
      this.label(text, x, nameY, state === 0 ? f.font : f.bold, state === 0 ? c.text : c.warn, colW - pad);
      const fill = state >= 2 ? 0 : (Math.floor(sig / 4) % (steps + 1)) / steps;
      const bw = colW * mc.armBarShare;
      this.bar(x - bw / 2, barY, bw, mc.barHeight * H / 2, fill, state === 1 ? c.heatFill : c.shieldFill, -1, null);
    }
    this.end();
  }

  /** Heat MFD (wide): heat bar with red zone and recovery mark on the left, lock state + progress on the right */
  drawMaskHeat(r) {
    const c = this.cfg, mc = this.mc, hud = this.hud, ctx = this.ctx, v = this.v, f = this.maskFonts.heat;
    const sim = this.sim;
    const H = r.h, pad = mc.pad * H;
    this.begin(r, false);
    const half = this.hasLock ? r.w * mc.heatSplit : r.w;
    ctx.textAlign = 'left';
    this.label(v.hot ? this.text.overheat : this.text.heat, r.x + pad, r.y + pad + mc.labelSize * H / 2,
      v.hot ? f.bold : f.font, v.hot ? c.warn : c.dim, half - 2 * pad);
    const bx = r.x + pad, bw = half - 2 * pad;
    const bh = mc.barHeight * H * mc.heatBarScale;
    const by = r.y + H - pad - bh;
    ctx.fillStyle = c.triFace;
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = c.heatRed;
    ctx.fillRect(bx + bw * hud.heatRedZoneShare, by, bw * (1 - hud.heatRedZoneShare), bh);
    const share = Math.min(1, v.heat / hud.percent);
    ctx.fillStyle = v.hot ? c.heatHot : c.heatFill;
    ctx.fillRect(bx, by, bw * share, bh);
    ctx.fillStyle = c.heatMark;
    const over = mc.heatMarkOverPx;
    ctx.fillRect(bx + bw * (sim.world.heat.recoverBelow / sim.world.heat.max), by - over,
      Math.max(1, c.lineWidth * H * mc.heatMarkWidth), bh + 2 * over);
    if (this.hasLock) {
      const st = v.lock;
      const color = st === LOCK.LOCKED ? c.lockOn : st === LOCK.NONE ? c.dim : c.lockSearch;
      const x0 = r.x + half + pad;
      const w = r.x + r.w - pad - x0;
      this.label(this.text.lock[st] ?? '', x0, r.y + pad + mc.labelSize * H / 2, st === LOCK.LOCKED ? f.bold : f.font, color, w);
      this.bar(x0, by, w, bh, v.lockFill / hud.percent, color, -1, null);
    }
    this.end();
  }

  /** Right ear (round): shield bar across the upper disc, the own mech schematic under it */
  drawMaskMid(r) {
    const c = this.cfg, mc = this.mc, v = this.v, hud = this.hud, f = this.maskFonts.mid;
    this.begin(r, true);
    const R = (Math.min(r.w, r.h) / 2) * mc.roundDisc;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    // the right ear's centre sits on the right screen edge: everything on its inner (left) half
    const M = mc.mid;
    const ix = cx - R * M.innerX;
    this.label(this.text.shield, ix, cy - R * M.labelY, f.font, c.dim, R * M.labelW);
    const bw = R * M.barW, bh = mc.barHeight * R * M.barH;
    this.bar(ix - bw / 2, cy - R * M.barY, bw, bh, v.sh / hud.percent, c.shieldFill, v.cap / hud.percent, c.shieldCap);
    const ss = R * M.schemSize;
    this.drawSchematic(ix - ss / 2, cy + R * M.schemY - ss / 2, ss, ss);
    this.end();
  }

  /** Left ear (round): the radar disc (no lock row: the lock is on the heat MFD) */
  drawMaskRadar(r, torsoYaw) {
    const mc = this.mc;
    this.begin(r, true);
    // the left ear's centre sits on the left screen edge: a smaller radar disc on its inner (right) half
    const D = (Math.min(r.w, r.h) / 2) * mc.roundDisc;
    const R = D * mc.radarEar.r;
    // ref (line / mark sizes) in the panel radar's proportion to its disc
    this.drawRadarDisc(r.x + r.w / 2 + D * mc.radarEar.innerX, r.y + r.h / 2, R, (2 * R) / this.cfg.radarDiscShare, torsoYaw);
    this.end();
  }

  /**
   * Radar disc at (cx, cy) radius R: rings, own triangle, Defense marks, mechs, missiles. `ref` = the length the dot
   * sizes are shares of (the panel screen's height; half a round screen). `c` = palette ([C37] the holo board's);
   * rings = false: no rings ([C41] the rhombus radar draws its own)
   */
  drawRadarDisc(cx, cy, R, ref, torsoYaw, c = this.cfg, rings = true) {
    const ctx = this.ctx, hud = this.hud;
    const sim = this.sim;
    const p = sim.player;
    ctx.strokeStyle = c.radarRing;
    ctx.lineWidth = Math.max(1, c.lineWidth * ref);
    if (rings) {
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, TAU);
      ctx.moveTo(cx + R / 2, cy);
      ctx.arc(cx, cy, R / 2, 0, TAU);
      ctx.stroke();
    }
    // me: triangle pointing up (torso direction)
    const t = c.meTriangle * ref;
    ctx.fillStyle = c.radarMe;
    ctx.beginPath();
    ctx.moveTo(cx, cy - t);
    ctx.lineTo(cx - t * 0.6, cy + t * 0.6);
    ctx.lineTo(cx + t * 0.6, cy + t * 0.6);
    ctx.closePath();
    ctx.fill();

    const scale = R / hud.radarRangeM;
    const cos = Math.cos(torsoYaw), sin = Math.sin(torsoYaw);
    const locked = p.lockState !== LOCK.NONE ? p.lockTarget : -1;
    const dotR = c.dotPx * ref;
    if (sim.monsters) this.drawRadarDefense(cx, cy, R, scale, cos, sin, dotR, locked);   // [C25] under the mechs
    for (let i = 0; i < sim.mechs.length; i++) {
      if (i === sim.playerIndex) continue;
      const o = sim.mechs[i];
      if (!o.alive) continue;
      this.radarPoint(o.x - p.x, o.z - p.z, cos, sin, scale, R);
      const x = cx + this.rx, y = cy - this.ry;
      if (i === locked) this.dot(x, y, dotR * 1.8, c.radarLock);
      // [C97] a neutral side (campaign civilians / gangs): the neutral colour
      this.dot(x, y, dotR, o.neutral === true ? CONTACT_HUD.neutral : o.team === p.team ? c.radarFriend : c.radarEnemy);
    }
    const veh = sim.vehicles;   // [C95] campaign vehicles: squares (mechs are dots), the locked one on a lock dot
    if (veh) {
      const s = dotR * VEHICLE_HUD.radarSize;
      const a = dotR * CONTACT_HUD.airSize;   // [C97] aircraft: a triangle pointing up
      for (let i = 0; i < veh.list.length; i++) {
        const o = veh.list[i];
        if (!o.alive || o.offstage) continue;
        this.radarPoint(o.x - p.x, o.z - p.z, cos, sin, scale, R);
        const x = cx + this.rx, y = cy - this.ry;
        if (VEHICLE_LOCK + i === locked) this.dot(x, y, (o.air ? a : s) * 1.8, c.radarLock);
        ctx.fillStyle = o.neutral ? CONTACT_HUD.neutral : o.team !== p.team ? c.radarEnemy : c.radarFriend;
        if (o.air) {
          ctx.beginPath();
          ctx.moveTo(x, y - a);
          ctx.lineTo(x - a * 0.85, y + a * 0.6);
          ctx.lineTo(x + a * 0.85, y + a * 0.6);
          ctx.closePath();
          ctx.fill();
        } else ctx.fillRect(x - s, y - s, 2 * s, 2 * s);
      }
    }
    const pool = sim.projectiles;
    const mr = c.missileDotPx * ref;
    let n = 0;
    for (let i = 0; i < pool.count && n < hud.radarMissileDots; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      n++;
      this.radarPoint(pr.x - p.x, pr.z - p.z, cos, sin, scale, R);
      this.dot(cx + this.rx, cy - this.ry, mr, pr.team === p.team ? c.radarOwnMissile : c.radarMissile);
    }
  }

  /** [C25] Portals (rings), the building (square), monsters (dots, boss bigger, the locked one ringed) */
  drawRadarDefense(cx, cy, R, scale, cos, sin, dotR, locked) {
    const ctx = this.ctx;
    const sim = this.sim;
    const p = sim.player;
    const D = DEFENSE_HUD;
    const portals = sim.world.defense?.portals;
    if (portals) {
      ctx.strokeStyle = D.radarPortal;
      const open = openPortalMask(sim, portals.length);   // closed portals are not on the radar
      for (let i = 0; i < portals.length; i++) {
        if (!portalIsOpen(open, i)) continue;
        this.radarPoint(portals[i].x - p.x, portals[i].z - p.z, cos, sin, scale, R);
        ctx.beginPath();
        ctx.arc(cx + this.rx, cy - this.ry, dotR * D.radarPortalSize, 0, TAU);
        ctx.stroke();
      }
    }
    const core = sim.core;
    if (core) {
      this.radarPoint(core.x - p.x, core.z - p.z, cos, sin, scale, R);
      const s = dotR * D.radarCoreSize;
      ctx.fillStyle = D.radarCore;
      if (core.alive) ctx.fillRect(cx + this.rx - s, cy - this.ry - s, s * 2, s * 2);
      else { ctx.strokeStyle = D.radarCore; ctx.strokeRect(cx + this.rx - s, cy - this.ry - s, s * 2, s * 2); }
    }
    const list = sim.monsters.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      this.radarPoint(o.x - p.x, o.z - p.z, cos, sin, scale, R);
      const x = cx + this.rx, y = cy - this.ry;
      const rr = dotR * (o.boss ? D.radarBossDot : D.radarMonsterDot);
      if (o.id + MONSTER_LOCK === locked) this.dot(x, y, rr * 1.8, this.cfg.radarLock);
      this.dot(x, y, rr, o.boss ? D.radarBoss : D.radarMonster);
    }
  }

  // ------------------------------------------------------------------------------------------------ [C37] holo boards

  /** Rounded rect path (x, y, w, h, corner radius rr) */
  roundRect(x, y, w, h, rr) {
    const ctx = this.ctx;
    const k = Math.min(rr, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + k, y);
    ctx.arcTo(x + w, y, x + w, y + h, k);
    ctx.arcTo(x + w, y + h, x, y + h, k);
    ctx.arcTo(x, y + h, x, y, k);
    ctx.arcTo(x, y, x + w, y, k);
    ctx.closePath();
  }

  /**
   * Starts a holo board in atlas rect r: transparent outside the rounded slab, translucent violet fill, outline and the
   * highlight stroke at the top (drawing holo())
   */
  holoBegin(r) {
    const ctx = this.ctx, cc = this.cc;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.clearRect(r.x, r.y, r.w, r.h);
    const bw = Math.max(1, cc.border.width * r.h);
    this.roundRect(r.x + bw / 2, r.y + bw / 2, r.w - bw, r.h - bw, this.capCorner);
    ctx.fillStyle = cc.fill;
    ctx.fill();
    ctx.globalAlpha = cc.border.alpha;
    ctx.strokeStyle = cc.glow;
    ctx.lineWidth = bw;
    ctx.stroke();
    const sh = cc.shine;
    ctx.globalAlpha = sh.alpha;
    ctx.strokeStyle = cc.light;
    ctx.lineWidth = Math.max(1, sh.width * r.h);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(r.x + Math.max(sh.x * r.w, this.capCorner), r.y + sh.y * r.h);
    ctx.lineTo(r.x + sh.w * r.w, r.y + sh.y * r.h);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'middle';
  }

  /** A row of `n` rounded pills from (x, centre y), `lit` of them in colour `on` (board height H) */
  pills(x, y, n, lit, on, H) {
    const cc = this.cc, ctx = this.ctx;
    const w = cc.pillW * H, h = cc.pillH * H, step = w + cc.pillGap * H;
    for (let i = 0; i < n; i++) {
      this.roundRect(x + i * step, y - h / 2, w, h, h / 2);
      ctx.fillStyle = i < lit ? on : cc.off;
      ctx.fill();
    }
  }

  /** holoL: both arms - name (or state) with ammo, readiness / magazine pills under it */
  drawHoloArms(r) {
    const cc = this.cc, ctx = this.ctx, f = this.capFonts.holoL;
    const p = this.sim.player;
    const H = r.h, pad = cc.pad * H;
    const steps = this.hud.lockRingSteps;
    this.holoBegin(r);
    ctx.textAlign = 'left';
    const arms = p.arms;
    for (let i = 0; i < arms.length; i++) {
      const arm = arms[i];
      const row = Math.min(arm.mount.index, cc.armRows.length - 1);
      const y = r.y + cc.armRows[row] * H;
      const sig = this.armSig[i];
      const state = sig % 4;
      const w = arm.weapon;
      const tx = this.textUp;
      const text = state === 3 ? tx.lost : state === 1 ? tx.reloading : state === 2 ? tx.overheat
        : w.magazine > 0 ? `${this.armLabelsUp[i]} ${arm.ammo}` : this.armLabelsUp[i];
      this.label(text, r.x + pad, y, f.font, state >= 2 ? cc.red : cc.glow, r.w - 2 * pad);
      const fill = (Math.floor(sig / 4) % (steps + 1)) / steps;
      const lit = state >= 2 ? 0 : state === 0 && w.magazine > 0 ? litOf(arm.ammo / w.magazine, cc.pills)
        : Math.round(fill * cc.pills);
      this.pills(r.x + pad, y + cc.pillBelow * H, cc.pills, lit, state === 1 ? cc.hot : cc.pink, H);
    }
    this.end();
  }

  /** holoR: speedometer (km/h, arc = share of the sprint speed) + heat and shield pill rows */
  drawHoloSpeed(r) {
    const cc = this.cc, ctx = this.ctx, v = this.v, f = this.capFonts.holoR, hud = this.hud;
    const p = this.sim.player;
    const H = r.h;
    this.holoBegin(r);
    const S = cc.speed;
    const cx = r.x + S.x * r.w, cy = r.y + S.y * H, R = S.r * H;
    const a0 = S.from * DEG, sweep = S.sweep * DEG;
    const share = p.def.sprintSpeed > 0 ? Math.min(1, Math.abs(p.speed) / p.def.sprintSpeed) : 0;
    ctx.lineWidth = Math.max(1, S.width * H);
    ctx.lineCap = 'round';
    ctx.strokeStyle = cc.off;
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0, a0 + sweep);
    ctx.stroke();
    if (share > 0) {
      ctx.strokeStyle = cc.glow;
      ctx.beginPath();
      ctx.arc(cx, cy, R, a0, a0 + sweep * share);
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    this.label(String(v.kmh), cx, cy, this.capSpeedFont.value, cc.light, 2 * R);
    this.label(this.textUp.kmh, cx, cy + R * S.unitDy, this.capSpeedFont.unit, cc.glow, 2 * R);
    // heat (amber, red while overheated) and shield pills; labels above
    const B = cc.bars;
    const x = r.x + B.x * r.w;
    const maxW = r.x + r.w - x - cc.pad * H;
    ctx.textAlign = 'left';
    this.label(v.hot ? this.textUp.overheat : this.textUp.heat, x, r.y + B.heatY * H, f.small, v.hot ? cc.red : cc.glow, maxW);
    this.pills(x, r.y + (B.heatY + cc.pillBelow) * H, B.segs, litOf(v.heat / hud.percent, B.segs), v.hot ? cc.red : cc.hot, H);
    this.label(this.textUp.shield, x, r.y + B.shieldY * H, f.small, cc.glow, maxW);
    this.pills(x, r.y + (B.shieldY + cc.pillBelow) * H, B.segs, litOf(v.sh / hud.percent, B.segs), cc.glow, H);
    this.end();
  }

  /** holoRadar: the radar disc in the board's palette */
  drawHoloRadar(r, torsoYaw) {
    this.holoBegin(r);
    const R = this.cc.radar.r * r.h;
    this.drawRadarDisc(r.x + r.w / 2, r.y + r.h / 2, R, (2 * R) / this.cfg.radarDiscShare, torsoYaw, this.holoPal);
    this.end();
  }

  /** holoCamo: the cloak outline (drawing camo()), dim: the simulation has no cloak, so it stays inactive */
  drawHoloCamo(r) {
    const cc = this.cc, ctx = this.ctx, k = this.camoK;
    this.holoBegin(r);
    ctx.globalAlpha = cc.camo.alpha;
    ctx.strokeStyle = cc.light;
    ctx.lineWidth = Math.max(1, cc.camo.width * k);
    ctx.setLineDash(this.camoDash);
    camoFigurePath(ctx, r.x + r.w / 2, r.y + r.h / 2 - COCKPIT_CAMO_FIGURE.mid * k, k);   // centred on the board
    ctx.stroke();
    this.end();
  }

  // ------------------------------------------------------------------------------------------------ [C41] shield screens

  /** Chamfered rect path (x, y, w, h, corner cuts cx / cy) */
  chamferPath(x, y, w, h, cx, cy) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + cx, y);
    ctx.lineTo(x + w - cx, y); ctx.lineTo(x + w, y + cy);
    ctx.lineTo(x + w, y + h - cy); ctx.lineTo(x + w - cx, y + h);
    ctx.lineTo(x + cx, y + h); ctx.lineTo(x, y + h - cy);
    ctx.lineTo(x, y + cy);
    ctx.closePath();
  }

  /**
   * Starts a shield screen in atlas rect r (opaque: the model's frame covers the cut corners): background, chamfered inner
   * outline. Sets this.padX / this.padY = the content margins (padSafe corner cuts)
   */
  shieldBegin(r, small) {
    const ctx = this.ctx, sc = this.sc;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.fillStyle = sc.background;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    const sf = small ? sc.safe.small : sc.safe.large;
    const cx = sf[0] * r.w * sc.padSafe, cy = sf[1] * r.h * sc.padSafe;
    this.padX = cx;
    this.padY = cy;
    const lw = Math.max(1, sc.inner.width * r.h);
    this.chamferPath(r.x + lw, r.y + lw, r.w - 2 * lw, r.h - 2 * lw, cx, cy);
    ctx.globalAlpha = sc.inner.alpha;
    ctx.strokeStyle = sc.glow;
    ctx.lineWidth = lw;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'middle';
  }

  /** shL: per arm (row by mount) its label (or state) with ammo, a charge beam with a bright head under it */
  drawShieldArms(r) {
    const sc = this.sc, ctx = this.ctx, f = this.shFonts.shL, A = sc.arms;
    const p = this.sim.player;
    const H = r.h;
    const steps = this.hud.lockRingSteps;
    this.shieldBegin(r, false);
    const x0 = r.x + this.padX, bw = r.w - 2 * this.padX;
    ctx.textAlign = 'left';
    for (let i = 0; i < p.arms.length; i++) {
      const arm = p.arms[i];
      const row = Math.min(arm.mount.index, A.rows.length - 1);
      const y = r.y + A.rows[row] * H;
      const sig = this.armSig[i];
      const state = sig % 4;
      const w = arm.weapon;
      const tx = this.textUp;
      const text = state === 3 ? tx.lost : state === 1 ? tx.reloading : state === 2 ? tx.overheat
        : w.magazine > 0 ? `${this.armLabelsUp[i]} ${arm.ammo}` : this.armLabelsUp[i];
      this.label(text, x0, y, f.font, state >= 2 ? sc.red : state === 1 ? sc.hot : sc.glow, bw);
      const fill = state >= 2 ? 0 : (Math.floor(sig / 4) % (steps + 1)) / steps;
      const by = y + A.beamDy * H, bh = A.beamH * H;
      ctx.fillStyle = sc.off;
      ctx.fillRect(x0, by, bw, bh);
      if (fill > 0) {
        ctx.fillStyle = state === 1 ? sc.hot : sc.glow;
        ctx.fillRect(x0, by, bw * fill, bh);
        const hw = A.headW * H, hh = A.headH * H;
        ctx.fillStyle = sc.light;
        ctx.fillRect(x0 + bw * fill - hw, by + bh / 2 - hh / 2, hw, hh);
      }
    }
    this.end();
  }

  /** shR: chevron speed ladder (lit = share of the sprint speed) with km/h above, the legs / torso twist tape below */
  drawShieldSpeed(r) {
    const sc = this.sc, ctx = this.ctx, v = this.v, f = this.shFonts.shR, S = sc.speed, T = sc.twist;
    const p = this.sim.player;
    const H = r.h;
    this.shieldBegin(r, false);
    const x0 = r.x + this.padX, w = r.w - 2 * this.padX, cx = r.x + r.w / 2;
    ctx.textAlign = 'center';
    this.label(`${v.kmh} ${this.textUp.kmh}`, cx, r.y + S.valueY * H, f.value, sc.light, w);
    const share = p.def.sprintSpeed > 0 ? Math.min(1, Math.abs(p.speed) / p.def.sprintSpeed) : 0;
    const st = w / S.n, y = r.y + S.y * H, h = S.h * H;
    ctx.lineWidth = Math.max(1, S.width * H);
    ctx.lineJoin = 'miter';
    for (let i = 0; i < S.n; i++) {
      const x = x0 + i * st;
      ctx.beginPath();
      ctx.moveTo(x, y - h / 2); ctx.lineTo(x + st * 0.5, y); ctx.lineTo(x, y + h / 2);
      ctx.strokeStyle = i < share * S.n ? sc.glow : sc.off;
      ctx.stroke();
    }
    // legs / torso: the torso twist against the legs (marker), centre = straight
    this.label(this.textUp.legsTorso, cx, r.y + T.labelY * H, f.font, sc.glow, w);
    const ty = r.y + T.y * H, th = T.h * H;
    ctx.lineWidth = Math.max(1, S.width * H * 0.5);
    ctx.strokeStyle = sc.off;
    ctx.beginPath();
    ctx.moveTo(x0, ty); ctx.lineTo(x0 + w, ty);
    ctx.moveTo(cx, ty - th / 2); ctx.lineTo(cx, ty + th / 2);
    ctx.stroke();
    const mx = cx + (v.twist / T.steps) * (w / 2), m = T.marker * H;
    ctx.beginPath();
    ctx.moveTo(mx, ty - m); ctx.lineTo(mx + m, ty); ctx.lineTo(mx, ty + m); ctx.lineTo(mx - m, ty);
    ctx.closePath();
    ctx.fillStyle = sc.light;
    ctx.fill();
    this.end();
  }

  /** [C41] Rhombus path (corners R up / down / sideways) around (cx, cy) */
  rhombPath(cx, cy, R) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(cx, cy - R); ctx.lineTo(cx + R, cy); ctx.lineTo(cx, cy + R); ctx.lineTo(cx - R, cy);
    ctx.closePath();
  }

  /** shRadar: the rhombus radar (outer / inner rhombus, cross, static view wedge), contacts clamped to the rhombus */
  drawShieldRadar(r, torsoYaw) {
    const sc = this.sc, ctx = this.ctx, Rd = sc.radar;
    this.shieldBegin(r, true);
    const R = Rd.r * r.h, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    ctx.globalAlpha = Rd.wedgeAlpha;
    ctx.beginPath();
    ctx.moveTo(cx, cy); ctx.lineTo(cx, cy - R); ctx.lineTo(cx + R / 2, cy - R / 2);
    ctx.closePath();
    ctx.fillStyle = sc.glow;
    ctx.fill();
    const ref = (2 * R) / this.cfg.radarDiscShare;
    ctx.lineWidth = Math.max(1, this.cfg.lineWidth * ref);
    ctx.strokeStyle = sc.glow;
    ctx.globalAlpha = Rd.crossAlpha;
    ctx.beginPath();
    ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
    ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
    ctx.stroke();
    ctx.globalAlpha = Rd.innerAlpha;
    this.rhombPath(cx, cy, R * Rd.inner);
    ctx.stroke();
    ctx.globalAlpha = 1;
    this.rhombPath(cx, cy, R);
    ctx.stroke();
    // contacts: the disc routine without its rings, clamped to the rhombus (radarPoint)
    this.rhombus = true;
    this.drawRadarDisc(cx, cy, R, ref, torsoYaw, this.shPal, false);
    this.rhombus = false;
    this.end();
  }

  /** shMech: the own mech parts (front view) as translucent outlined boxes by state */
  drawShieldMech(r) {
    const sc = this.sc, ctx = this.ctx, M = sc.mech;
    this.shieldBegin(r, true);
    const sm = this.schem;
    const pad = M.pad * r.h;
    const aw = r.w - 2 * this.padX, ah = r.h - 2 * pad;
    const k = Math.min(aw / (sm.maxX - sm.minX), ah / sm.maxY);
    const x0 = r.x + (r.w - (sm.maxX - sm.minX) * k) / 2;
    const y0 = r.y + (r.h - sm.maxY * k) / 2;
    const parts = this.sim.player.def.parts;
    ctx.lineWidth = Math.max(1, M.lineWidth * r.h);
    for (let i = 0; i < parts.length; i++) {
      const b = parts[i].box;
      const st = this.partState[i];
      const color = st === PART_STATE_BROKEN ? DEFENSE_HUD.service.armBrokenColor   // [C60] broken arm
        : st <= 0 ? sc.glow : st === 1 ? sc.hot : st === 2 ? sc.red : sc.off;
      const x = x0 + (b[0] - sm.minX) * k, y = y0 + (sm.maxY - b[4]) * k;
      const w = Math.max(1, (b[3] - b[0]) * k - 1), h = Math.max(1, (b[4] - b[1]) * k - 1);
      ctx.globalAlpha = M.fillAlpha;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.strokeRect(x, y, w, h);
    }
    this.end();
  }

  /**
   * Radar offset of a world offset (dx, dz) -> this.rx (right), this.ry (forward); beyond the range on the rim ([C41]
   * on the rhombus |x| + |y| = R while this.rhombus)
   */
  radarPoint(dx, dz, cos, sin, scale, R) {
    let rx = (dx * cos - dz * sin) * scale;
    let fy = (-dx * sin - dz * cos) * scale;
    const len = this.rhombus ? Math.abs(rx) + Math.abs(fy)
      : this.squareClamp ? Math.max(Math.abs(rx), Math.abs(fy))   // [C44] square radar
        : Math.sqrt(rx * rx + fy * fy);
    if (len > R) { rx *= R / len; fy *= R / len; }
    this.rx = rx;
    this.ry = fy;
  }

  dispose() {
    this.ctx = null;
  }
}
