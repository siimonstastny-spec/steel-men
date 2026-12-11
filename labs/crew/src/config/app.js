// STEEL MEN: Crew - application constants (name, version, link back to the RTS).
// All paths are relative: the project also runs as the lab `labs/crew/` inside the RTS.

/** Game name (brand shown in the menu title and the page title; not translated). "Brand: Subtitle" - the menu splits it at the colon */
export const GAME_NAME = 'STEEL MEN: Crew';
export const GAME_NAME_SEPARATOR = ': ';
export const CREW_VERSION = 'poc-0.14';

/** Page paths containing this part mean the project runs as a lab inside the RTS */
export const LAB_PATH_PART = '/labs/';
/** Back to STEEL MEN when running as a lab (relative to labs/crew/index.html) */
export const RTS_LAB_URL = '../../index.html';
/** Back to STEEL MEN when running on its own (the local RTS server) */
export const RTS_LOCAL_URL = 'http://localhost:8080/';

/** Where the "Back to STEEL MEN" button leads (evaluated when called: needs `location`) */
export function rtsUrl(pathname = globalThis.location?.pathname ?? '') {
  return pathname.includes(LAB_PATH_PART) ? RTS_LAB_URL : RTS_LOCAL_URL;
}

/** Boot loader and other session-scoped keys (all browser storage keys of this project start with the prefix) */
export const STORAGE_PREFIX = 'steelMenCrew.';
