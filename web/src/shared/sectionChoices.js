import { isFeedItem, isFeedSection } from '../places/feed/edition.js';
import { isFavouriteItem, favouriteSet } from '../places/feed/tiers.js';
import { accountsOf, isPlain, isWithAgent } from '../places/mail/list.js';

export const MAIL_SECTIONS = Object.freeze({ matters: 'Matters now', recent: 'Still relevant', earlier: 'Earlier' });
export const FEED_SECTIONS = Object.freeze({ 'for-you': 'For you', more: 'More' });

export function sectionChoices(state, item) {
  if (!item || state.isReadOnly || item.status !== 'active' || item.hiddenBy) return null;
  if (state.section === 'mail' && item.kind === 'mail' && item.mail?.box === 'inbox' && state.mail?.isOn && !isPlain(state)) {
    const accounts = accountsOf(state);
    if (!accounts.length || accounts.some((account) => account.source === item.mail.account && isWithAgent(account))) return MAIL_SECTIONS;
  }
  if (isFeedSection(state.section) && isFeedItem(item) && !state.feed?.topic && !isFavouriteItem(item, favouriteSet(state.feed?.favourites))) return FEED_SECTIONS;
  return null;
}

export function sectionEntries(store, state, item, current) {
  return Object.entries(sectionChoices(state, item) || {})
    .filter(([section]) => section !== current)
    .map(([section, title]) => ({ label: `Move to ${title}`, act: () => store.moveToSection(item.id, section) }));
}
