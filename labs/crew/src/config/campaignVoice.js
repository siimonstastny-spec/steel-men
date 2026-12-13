// STEEL MEN: Crew - campaign dubbing (block C114): the character voices of the radio and the cutscene subtitles
// (src/audio/CampaignVoice.js). Files: tools/render-crew-dub.ps1 -> sounds/crew/dub/<folder>/<file>.mp3 + index.json.
import { ANNOUNCER } from './announcer.js';

export const CAMPAIGN_VOICE = Object.freeze({
  root: 'sounds/crew/dub/',           // from the project root (AUDIO_ROOT_URL)
  indexFile: 'index.json',            // { version, ext, folders: { <mission / cutscene id>: { <file>: seconds } } }
  indexVersion: 1,
  castFile: 'data/campaign/voices.json',   // character -> filter (the voice itself is baked into the files)
  merc: 'merc',                       // speaker id of the mercenary: file <key>.<gender> ('m' / 'f' of the campaign save)
  genders: Object.freeze(['m', 'f']),
  defaultGender: 'm',                 // a save without gender (old / test) speaks with merc_m
  // radio filter per voices.json `filter`: 'radio' = the Crew announcer's radio (band-pass, soft clip, hiss, squelch clicks);
  // 'clean' = straight voice (no clicks, no hiss). An unknown name = 'radio'.
  filters: Object.freeze({ radio: ANNOUNCER.radio, clean: null }),
  defaultFilter: 'radio',
  // level: the voice goes on its own chain at master x alerts (settings.audio) x gain - the announcer's category
  gain: 1,
  // effects ducked while a line plays (as the announcer: ANNOUNCER.duckGain / attack / release)
  duckGain: 0.45,
  // Announcer first (rule C114): an announcement over a running line ducks the line to announcerDuck for announcerDuckSec,
  // the line goes on underneath (the subtitle stays). A line never ducks the announcer.
  announcerDuck: 0.25,
  announcerDuckSec: 1.6,
  duckRampSec: 0.06,                  // time constant of the line's gain changes (no crackle)
  stopFadeSec: 0.05,                  // a stopped line fades this fast
  warnOnce: true,                     // a missing file / folder warns once in the console (then silence)
  // a cutscene whose dubbed line is still on air when its fade-out should start waits (camera at its last key), at most this
  cutsceneHoldMaxSec: 6,
  // [C114 QA] the mission's intro cutscene starts once its voice files are fetched (the first line would start late and be
  // cut off at the end), at most after this long (slow network: the cutscene goes on, late lines stay subtitles)
  readyTimeoutSec: 3,
});
