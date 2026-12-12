// STEEL MEN: Crew - hooks of the campaign's story UI (block C92 <-> block C93, docs/blocks/C92.md "Rozhraní s C93"). C93
// makes the radio window, the choice screen and the cutscene player; whoever wires them (main.js, the coordinator) registers
// them here once. Without a registration loadStoryUi() (awaited by the arena and the menu before a mission) takes C93's own
// modules (src/view/campaign/Radio.js, CutscenePlayer.js, src/ui/CampaignChoice.js) as the defaults; when they cannot be
// loaded the flow still goes on: radio lines show as subtitles in the mission HUD, the choice takes the first option (with
// a console warning), a cutscene is skipped.
//
//   setCampaignHooks({ onMissionChoice, playCutscene, createRadio });   // any subset; null = back to the default
//   await missionChoice(mission, context)     // -> option id (MainMenu, after a won mission with a choice)
//   await playMissionCutscene(id, sceneContext)   // Arena.js: intro before the shutter opens, outro after a win
//   createMissionRadio(context)               // Arena.js: { push(msg), update(dt), clear(), dispose() } | null (= HUD subtitles)
//
// Shapes (the agreement):
//   radio message (simulation notice): { kind: 'radio', speaker: <campaign character id> | 'merc', key: <i18n key>, duration?: s }
//   onMissionChoice(mission, context) -> Promise<optionId>; mission = cleaned C91 mission (mission.choice = choice id),
//     context = { data (cleaned campaign), save (profile.campaign), result (the round result) }
//   playCutscene(id, sceneContext) -> Promise<void>; id = script cutscenes.intro / outro (data/campaign/cutscenes/<id>.json),
//     sceneContext = { scene, camera, renderer, root, size: { w, h }, arena: { id, half, data }, sim, t, render(): draws the
//     arena with the camera as set, hideHud(on): HUD + cockpit hidden / shown, missionId }
//   createRadio(context) -> radio; context = { root (arena layer), t, missionId, save (profile.campaign), data (campaign) }

// [C101] onEnding(context) -> Promise<ending option id>: the last choice after the final mission (C93 showCampaignEnding)
const hooks = { onMissionChoice: null, playCutscene: null, createRadio: null, onEnding: null };
// C93's modules as the defaults (loadStoryUi); null = not loaded (yet / failed)
const story = { onMissionChoice: null, playCutscene: null, createRadio: null, onEnding: null };
let closeChoice = null;   // [C101 review 1.2] C93 closeCampaignChoice once loaded

/** [C101 review 1.2] The menu / lab goes away: a choice / ending / epilogue screen still open is closed (no-op if none) */
export function closeStoryUi() {
  try { closeChoice?.(); } catch (err) { console.warn('[crew] campaign: closing the choice screen failed', err); }
}
let storyJob = null;

/**
 * Loads C93's story UI once as the defaults of the hooks nobody registered. Never rejects: a module that is missing
 * leaves its default (subtitles / first option / no cutscene).
 */
export function loadStoryUi() {
  if (!storyJob) {
    const load = (path) => import(path).catch((err) => { console.warn(`[crew] campaign: ${path} not loaded`, err); return null; });
    storyJob = Promise.all([load('../view/campaign/Radio.js'), load('../view/campaign/CutscenePlayer.js'), load('../ui/CampaignChoice.js')])
      .then(([radio, cutscene, choice]) => {
        if (typeof radio?.Radio === 'function') {
          const Radio = radio.Radio;
          story.createRadio = ({ root, data = null, save = null }) => new Radio({ root, data, save });
        }
        if (typeof cutscene?.playCutscene === 'function') story.playCutscene = cutscene.playCutscene;
        if (typeof choice?.showCampaignChoice === 'function') story.onMissionChoice = choice.showCampaignChoice;
        if (typeof choice?.showCampaignEnding === 'function') story.onEnding = choice.showCampaignEnding;   // [C101]
        if (typeof choice?.closeCampaignChoice === 'function') closeChoice = choice.closeCampaignChoice;   // [C101 review 1.2]
      });
  }
  return storyJob;
}

const hook = (k) => hooks[k] ?? story[k];

/** Registers C93's functions (any subset; a non-function = the default again) */
export function setCampaignHooks(next = {}) {
  for (const k of Object.keys(hooks)) if (Object.hasOwn(next, k)) hooks[k] = typeof next[k] === 'function' ? next[k] : null;
}

/** Which hooks are registered (debug / tests) */
export const campaignHooks = () => ({ onMissionChoice: !!hook('onMissionChoice'), playCutscene: !!hook('playCutscene'), createRadio: !!hook('createRadio') });

/** The option the player picks after a won mission with a choice (default: the first option, a warning) */
export async function missionChoice(mission, context = {}) {
  const options = context?.data?.choices?.[mission?.choice]?.options ?? [];
  const fn = hook('onMissionChoice');
  if (fn) {
    const id = await fn(mission, context);
    if (options.length === 0 || options.some((o) => o.id === id)) return id;
    console.warn(`[crew] campaign: choice hook returned an unknown option "${id}" - the first one is taken`);
  } else {
    console.warn('[crew] campaign: no choice screen registered (C93 onMissionChoice) - the first option is taken');
  }
  return options[0]?.id ?? null;
}

/**
 * [C101] The ending after the final mission (outline 9a: the ending choice + the epilogue card with the credits and the
 * finale reward). Resolves with the ending option id; no hook / an unknown id = the first option (a warning); null = the
 * data has no ending. context = { data (cleaned campaign), save }.
 */
export async function missionEnding(context = {}) {
  const options = context?.data?.ending?.options ?? [];
  if (options.length === 0) return null;
  const fn = hook('onEnding');
  if (fn) {
    try {
      const id = await fn(context);
      if (options.includes(id)) return id;
      console.warn(`[crew] campaign: ending hook returned an unknown option "${id}" - the first one is taken`);
    } catch (err) { console.warn('[crew] campaign: ending screen failed - the first option is taken', err); }
  } else {
    console.warn('[crew] campaign: no ending screen registered (C93 showCampaignEnding) - the first option is taken');
  }
  return options[0];
}

/** A cutscene (resolves when it is over / skipped; never rejects). No hook = skipped. */
export async function playMissionCutscene(id, sceneContext, opts = undefined) {
  const fn = hook('playCutscene');
  if (!id || !fn) return;
  try { await fn(id, sceneContext, opts); } catch (err) { console.warn(`[crew] campaign: cutscene ${id} failed`, err); }
}

/** The radio window for a mission (null = none registered: the mission HUD shows the lines as subtitles) */
export function createMissionRadio(context) {
  const fn = hook('createRadio');
  if (!fn) return null;
  try { return fn(context) ?? null; } catch (err) { console.warn('[crew] campaign: radio not created', err); return null; }
}
