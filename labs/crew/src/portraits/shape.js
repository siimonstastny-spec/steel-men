// STEEL MEN: Crew - pilot portraits (block C87): shape check of a portrait id that is stored (profile) or arrives from outside
// (network lobby, start payload). Whether the id exists and is owned is checked against the catalog (catalog.js / Profile rules).
// Pure, no catalog needed (Profile.js and src/net use it).
import { PORTRAIT_LIMITS } from '../config/portraits.js';

export const validPortraitId = (v) => typeof v === 'string' && PORTRAIT_LIMITS.idPattern.test(v);

/** A portrait id from outside made valid in shape: the id or '' (unknown / none: the UI shows the silhouette) */
export const cleanPortraitId = (v) => (validPortraitId(v) ? v : '');
