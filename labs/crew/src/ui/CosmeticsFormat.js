// STEEL MEN: Crew - text helpers of the cosmetics (block C18), shared by the shop, the workshop row and the hangar.
// All texts go through i18n t(key); an item without a name key falls back to a readable form of its id (bunny_ears -> Bunny ears).
import { COSMETIC_CURRENCY } from '../config/cosmetics.js';
import { t } from '../i18n/i18n.js';
import { factionName, humanize, money, tr } from './HangarFormat.js';

export const cosmeticName = (item) => tr(`cosmetic.${item.id}.name`, humanize(item.id));
export const cosmeticDesc = (item) => tr(`cosmetic.${item.id}.desc`, '');
export const cosmeticSlotName = (slot) => tr(`cosmetics.slot.${slot}`, humanize(slot));

/** "All factions" or the faction names of the item */
export function cosmeticFactionsText(item, catalog) {
  if (!item.factions) return t('cosmetics.allFactions');
  return item.factions.map((f) => (catalog ? factionName(catalog, f) : f)).join(', ');
}

/** "Free" / "<amount> (premium)" */
export function cosmeticPriceText(item) {
  return item.price.currency === COSMETIC_CURRENCY.FREE ? t('cosmetics.price.free') : t('cosmetics.price.premium', { amount: money(item.price.amount) });
}
