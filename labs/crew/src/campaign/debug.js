// STEEL MEN: Crew - campaign console commands (block C91): mission results without the simulation (block K3 plays the missions
// later), so the progress, the choices' effects, the reward portraits and the achievements can be tried now.
// Not pure (reads / writes the profile). window.steelMenCrew.campaign (installCampaignDebug; main.js may also list it itself):
//
//   await steelMenCrew.campaign.complete()                       // the next mission, success (first option of a choice)
//   await steelMenCrew.campaign.complete('z3', { choice: 'obey' })
//   await steelMenCrew.campaign.complete('v5', { choice: 'kill', ending: 'fly' })
//   await steelMenCrew.campaign.complete('r1', { success: false })   // a failed mission: nothing changes
//   await steelMenCrew.campaign.completeChapter('earth')         // every open mission of the chapter in turn
//   await steelMenCrew.campaign.completeChapter()                // the chapter of the next open mission
//   await steelMenCrew.campaign.create('f', 'merc_f1')           // a mercenary without the screen
//   steelMenCrew.campaign.state(); steelMenCrew.campaign.reset(); await steelMenCrew.campaign.data()
//   [C96] steelMenCrew.campaign.difficulty('hard')                 // the choice for the next missions (no id = the current one)
//   await steelMenCrew.campaign.complete('z1', { difficulty: 'hard' }) // a result on that difficulty (also a replay: raises the record)
//   await steelMenCrew.campaign.completeAll('hard')                // every mission (replays too) on that difficulty -> campaign_hard
import { getCampaign, getOwnedPortraitIds, updateCampaign } from '../core/Profile.js';
import { loadPortraitCatalog } from '../portraits/data.js';
import { campaignNow, loadCampaign } from './data.js';
import { applyMissionResult, createMercenary, effectsFor, missionStates, nextMission, resetCampaign, setCampaignDifficulty, setCampaignEnding } from './progress.js';
import { getMission } from './campaign.js';

const clone = (v) => JSON.parse(JSON.stringify(v));

/** The loaded data (the screens' check with the catalog) or a fresh load in shape only */
const data = async () => campaignNow() ?? loadCampaign();

/** One mission result; returns { ok, code, events } (the save is changed only when ok) */
async function complete(missionId = null, { success = true, choice = null, ending = null, difficulty = null } = {}) {
  const d = await data();
  const id = missionId ?? nextMission(getCampaign(), d)?.id;
  const mission = getMission(d, id);
  if (!mission) return { ok: false, code: 'unknown', events: null };
  const pick = choice ?? (mission.choice ? d.choices[mission.choice].options[0].id : null);
  const r = applyMissionResult(getCampaign(), id, { success, choice: pick, ending: ending ?? undefined, difficulty: difficulty ?? undefined }, d);
  if (r.ok) updateCampaign(() => r.save);
  console.info(`[crew] campaign ${id}:`, r.ok ? 'ok' : r.code, r.events);
  return { ok: r.ok, code: r.code, events: r.events };
}

export const campaignDebug = Object.freeze({
  state: () => clone(getCampaign()),
  data,
  complete,
  /** Every remaining mission of a chapter (first options of the choices); no id = [C91 QA] the chapter of the next open mission */
  async completeChapter(chapterId = null) {
    const d = await data();
    const id = chapterId ?? nextMission(getCampaign(), d)?.chapter ?? null;
    const out = [];
    for (const m of d.missions.filter((x) => x.chapter === id)) {
      if (getCampaign().done.includes(m.id)) continue;
      const r = await complete(m.id);
      out.push(r);
      if (!r.ok) break;
    }
    return out;
  },
  async create(gender, portrait) {
    const r = createMercenary(getCampaign(), { gender, portrait, seed: Math.floor(Math.random() * 0x100000000) >>> 0 },
      { portraits: await loadPortraitCatalog(), owned: getOwnedPortraitIds() });
    if (r.ok) updateCampaign(() => r.save);
    return { ok: r.ok, code: r.code };
  },
  async ending(id) {
    const r = setCampaignEnding(getCampaign(), await data(), id);
    if (r.ok) updateCampaign(() => r.save);
    return { ok: r.ok, code: r.code };
  },
  async missions() { return missionStates(getCampaign(), await data()).map((s) => `${s.mission.id}:${s.state}${s.mission.bad ? ' (bad)' : ''}`); },
  effects: (missionId) => effectsFor(getCampaign(), missionId),
  /** [C96] The difficulty choice (no id = just read it) */
  difficulty(id = null) {
    if (id === null) return getCampaign().difficulty;
    const r = setCampaignDifficulty(getCampaign(), id);
    if (r.ok) updateCampaign(() => r.save);
    return r.ok ? r.save.difficulty : r.code;
  },
  /** [C96] Every mission in data order on one difficulty (open ones done, done ones replayed) */
  async completeAll(difficulty = null) {
    const d = await data();
    const out = [];
    for (const m of d.missions) {
      const r = await complete(m.id, { difficulty });
      out.push(r);
      if (!r.ok) break;
    }
    return out;
  },
  /** A new campaign (the earned portraits stay) - no confirmation here */
  reset() { updateCampaign((s) => resetCampaign(s)); return clone(getCampaign()); },
});

/** Puts campaignDebug on window.steelMenCrew.campaign (once window.steelMenCrew exists: main.js makes it after the menu) */
export function installCampaignDebug() {
  const root = globalThis.window?.steelMenCrew;
  if (root && typeof root === 'object' && !root.campaign) root.campaign = campaignDebug;
}
