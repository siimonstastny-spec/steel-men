// STEEL MEN: Crew - team deathmatch respawn screen (block C67). Over the spectator view while the own mech waits for its
// reinforcement (sim/reinforce.js REINF.DOWN / QUEUED): "Destroyed · reinforcements in 8 s" (or "waiting for a lift"),
// one tile per loadout choice (name, C66 role badges, faction, power, HP, speed), the next pick framed. The pick goes into
// the player's command (PlayerController.loadoutChoice -> cmd.loadoutChoice); the simulation takes it at the arrival.
// With no reinforcements left the mech is out (REINF.OUT): the screen stays hidden and the spectator works as before.
//
// Control through the action layer (src/input): previous / next = fireLeftPressed / fireRightPressed, or the turn stick
// (turnX past TDM_RESPAWN.stickThreshold, repeated every repeatSeconds); confirm = lockPressed (folds the tiles away
// until the next death). A tap / click on a tile picks it (touch and mouse are sources of the same choice).
//
//   const tiles = buildRespawnTiles({ catalog, balance, defs: sim.reinforce.defs[me], loadouts, names });
//   const rs = new RespawnScreen(root, { t, sim, me, tiles, onPick: (k) => { controller.loadoutChoice = k; } });
//   rs.update(dt, actions) -> true while it is shown (it took this frame's presses)   rs.reset()   rs.dispose()
import { REINF, reinforceState, reinforceSeconds, loadoutChoiceNext } from '../sim/reinforce.js';
import { TDM_RESPAWN } from '../config.js';
import { summarize } from '../loadout/loadout.js';
import { loadoutRoles, mechRoles, primaryRole } from '../loadout/roles.js';
import { esc, factionName, humanize, roleBadgesHtml, roleName, savedLoadoutName } from './HangarFormat.js';

// [C137] RTS menu look (menu.css variables: font, brushed plates, neon accent of a picked choice = .faction / .faction.on)
const CSS = `
.smc-respawn { position: absolute; left: 50%; bottom: 12%; transform: translateX(-50%); max-width: 94vw; display: none;
  flex-direction: column; align-items: center; gap: 10px; font: 13px/1.3 var(--menu-font); color: var(--menu-text);
  text-shadow: 0 1px 2px #000; pointer-events: none; }
.smc-respawn.smc-on { display: flex; }
.smc-respawn-title { font-weight: 700; font-size: 18px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--menu-text-bright); }
.smc-respawn-hint { color: var(--menu-muted); font-size: var(--menu-font-small); letter-spacing: 0.04em; }
.smc-respawn-tiles { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.smc-respawn.smc-folded .smc-respawn-tiles, .smc-respawn.smc-folded .smc-respawn-hint { display: none; }
.smc-respawn-tile { pointer-events: auto; cursor: pointer; min-width: 128px; max-width: 180px; min-height: var(--ui-hit-target); box-sizing: border-box;
  padding: 6px 9px; text-align: left; color: inherit; font: inherit; border-radius: 0;
  background: var(--menu-brushed), var(--menu-faction-bg); border: 1px solid var(--menu-border); box-shadow: var(--menu-edge);
  transition: border-color 0.12s, box-shadow 0.12s; }
.smc-respawn-tile:hover { border-color: var(--menu-border-hover); }
.smc-respawn-tile:focus-visible { outline: 1px solid var(--menu-accent); outline-offset: 2px; }
.smc-respawn-tile.smc-sel { border-color: var(--menu-accent); background: var(--menu-brushed), var(--menu-selected-bg); box-shadow: var(--menu-edge), var(--menu-neon-glow); }
.smc-respawn-tile b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: uppercase;
  letter-spacing: 0.08em; color: var(--menu-text-bright); }
.smc-respawn-tile small { display: block; color: var(--menu-muted); font-size: var(--menu-font-small); }
.smc-respawn-roles { display: flex; gap: 4px; flex-wrap: wrap; margin: 3px 0; min-height: 16px; }
.smc-respawn .role-badge { display: inline-flex; align-items: center; gap: 3px; padding: 0 4px; border: 1px solid var(--menu-border-soft);
  border-radius: 2px; font-size: 10px; line-height: 15px; white-space: nowrap; text-transform: uppercase; }
.smc-respawn .role-badge i { font-style: normal; color: var(--menu-accent-text); }
`;

/**
 * Tile data of the own loadout choices: [{ name, badgesHtml, faction, power, hp, speed }] in choice order.
 * defs = sim.reinforce.defs[me] (prepared mech definitions: id, maxHp, walkSpeed); loadouts[k] = the workshop loadout of
 * choice k when the caller knows it (null = a balance mech: roles from its balance entry, no power / faction); names[k] =
 * a shown name (null = the saved loadout's name, else its main role, else the mech id).
 */
export function buildRespawnTiles({ catalog = null, balance = null, defs = [], loadouts = null, names = null }) {
  return defs.map((def, k) => {
    const loadout = loadouts?.[k] ?? null;
    const entry = balance?.mechs?.[def.id] ?? null;
    let roles = [];
    if (catalog) roles = loadout ? loadoutRoles(catalog, loadout) : (entry ? mechRoles(catalog, entry) : []);
    const sum = catalog && loadout ? summarize(catalog, loadout) : null;
    let name = names?.[k] ?? null;
    if (!name && catalog && loadout) name = savedLoadoutName(catalog, loadout, k);
    if (!name) {
      const main = catalog && loadout ? primaryRole(catalog, loadout) : roles[0];
      name = main ? roleName(main) : humanize(def.id);
    }
    return {
      name,
      badgesHtml: catalog ? roleBadgesHtml(catalog, roles) : '',
      faction: catalog && loadout?.faction ? factionName(catalog, loadout.faction) : '',
      power: sum?.power ?? null,
      hp: Math.round(def.maxHp ?? 0),
      speed: Math.round((def.walkSpeed ?? 0) * 10) / 10,
    };
  });
}

export class RespawnScreen {
  /**
   * @param {HTMLElement} root  the arena root (over the HUD)
   * @param {{ t: Function, sim: object, me: number, tiles: object[], onPick: (k: number) => void }} opts
   */
  constructor(root, { t, sim, me, tiles, onPick }) {
    this.t = t;
    this.sim = sim;
    this.me = me;
    this.onPick = onPick;
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    root.appendChild(this.style);
    this.box = document.createElement('div');
    this.box.className = 'smc-respawn';
    this.box.style.zIndex = String(TDM_RESPAWN.zIndex);
    this.title = document.createElement('div');
    this.title.className = 'smc-respawn-title';
    this.box.appendChild(this.title);
    this.list = document.createElement('div');
    this.list.className = 'smc-respawn-tiles';
    this.box.appendChild(this.list);
    this.hint = document.createElement('div');
    this.hint.className = 'smc-respawn-hint';
    this.hint.textContent = t('respawn.hint');
    this.box.appendChild(this.hint);
    root.appendChild(this.box);
    this.tiles = tiles.map((d, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'smc-respawn-tile';
      b.dataset.choice = String(k);
      b.innerHTML = `<b>${esc(d.name)}</b><span class="smc-respawn-roles">${d.badgesHtml}</span>`
        + (d.faction ? `<small>${esc(d.faction)}</small>` : '')
        + (d.power !== null ? `<small>${esc(t('respawn.power', { n: d.power }))}</small>` : '')
        + `<small>${esc(t('respawn.stats', { hp: d.hp, speed: d.speed }))}</small>`;
      this.list.appendChild(b);
      return b;
    });
    this.onClick = (e) => {
      const b = e.target.closest?.('.smc-respawn-tile');
      if (b) { e.stopPropagation(); this.pick(Number(b.dataset.choice)); }
    };
    this.list.addEventListener('click', this.onClick);
    this.shown = false;
    this.folded = false;
    this.sel = -1;          // framed tile
    this.overBoot = false;  // [C67] setOverBoot: above the boot view (round start)
    this.repeat = 0;        // s until the stick repeats
    this.textTimer = 0;     // s until the title is rewritten
    this.lastText = '';
  }

  /** Pick choice k (clamped): frames it and hands it to onPick (the player's command) */
  pick(k) {
    const n = this.tiles.length;
    if (n === 0) return;
    const c = Math.max(0, Math.min(n - 1, k));
    if (c !== this.sel) {
      if (this.sel >= 0) this.tiles[this.sel].classList.remove('smc-sel');
      this.tiles[c].classList.add('smc-sel');
      this.sel = c;
    }
    this.onPick?.(c);
  }

  /**
   * Per frame. actions = the action layer's state (InputManager.actions). Returns true while the screen is shown (the
   * caller then does not use this frame's fire / lock presses for the spectator).
   */
  update(dt, actions) {
    const s = reinforceState(this.sim, this.me);
    const riding = s === REINF.ARRIVING;   // the lift ride: only the line "systems starting" (the shutter opens, Arena)
    const on = s === REINF.DOWN || s === REINF.QUEUED || riding;
    if (on !== this.shown) {
      this.shown = on;
      this.box.classList.toggle('smc-on', on);
      if (on && !riding) {   // a new wait: the tiles open, the player's last pick framed
        this.folded = false;
        this.box.classList.remove('smc-folded');
        // own last pick first: a network mirror never steps the simulation, its `next` stays 0 (review Z1); the
        // simulation's next choice only before the first pick
        this.pick(this.sel >= 0 ? this.sel : loadoutChoiceNext(this.sim, this.me));
      }
      this.textTimer = 0;
    }
    if (!on) return false;
    if (riding && !this.folded) { this.folded = true; this.box.classList.add('smc-folded'); }
    this.textTimer -= dt;
    if (this.textTimer <= 0) {
      this.textTimer = TDM_RESPAWN.tickSeconds;
      const sec = Math.ceil(reinforceSeconds(this.sim, this.me));
      const first = (this.sim.mechs[this.me]?.stats?.deaths ?? 0) === 0;
      const text = riding ? this.t('respawn.boot') : s === REINF.QUEUED ? this.t('respawn.waitLift')
        : this.t(first ? 'respawn.start' : 'respawn.down', { n: sec });
      if (text !== this.lastText) { this.lastText = text; this.title.textContent = text; }
    }
    if (actions && !this.folded && this.tiles.length > 1) {
      let dir = actions.fireRightPressed ? 1 : actions.fireLeftPressed ? -1 : 0;
      const x = actions.turnX ?? 0;
      if (dir === 0 && Math.abs(x) >= TDM_RESPAWN.stickThreshold) {
        this.repeat -= dt;
        if (this.repeat <= 0) { dir = x > 0 ? 1 : -1; this.repeat = TDM_RESPAWN.repeatSeconds; }
      } else if (Math.abs(x) < TDM_RESPAWN.stickThreshold) this.repeat = 0;
      if (dir !== 0) this.pick((this.sel + dir + this.tiles.length) % this.tiles.length);
    }
    if (actions?.lockPressed && !this.folded) { this.folded = true; this.box.classList.add('smc-folded'); }
    return true;
  }

  /** New round: hidden until the own mech waits again */
  /**
   * [C67] Above the boot view (round start: the loadout of the start ride is picked behind the held shutter, the boot view
   * covers the arena then) or at its usual place under the pause card. Per frame is fine: writes only on change.
   */
  setOverBoot(on) {
    if (on === this.overBoot) return;
    this.overBoot = on;
    this.box.style.zIndex = String(on ? TDM_RESPAWN.overBootZIndex : TDM_RESPAWN.zIndex);
  }

  reset() {
    this.shown = false;
    this.folded = false;
    this.lastText = '';
    this.box.classList.remove('smc-on', 'smc-folded');
  }

  dispose() {
    this.list.removeEventListener('click', this.onClick);
    this.box.remove();
    this.style.remove();
  }
}
