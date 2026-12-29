/**
 * "Favourites only": one star joined to the left of a list's own filter, in the Feed and in Mail. It only filters what is
 * already in the page. Each place remembers its own choice in this browser.
 */
import { iconSvg } from './icons.js';

const WORDS = {
  feed: ['Show favourites only', 'Showing favourites only'],
  mail: ['Show favourite senders only', 'Showing favourite senders only'],
};

/** The star and the control it belongs to, in one outline. */
export function renderFavouritesPair(place, isOn, control = '') {
  const label = WORDS[place][isOn ? 1 : 0];
  return `<span class="fvo${control ? '' : ' is-alone'}"><button type="button" class="fvo-star" data-key="favourites-only" data-action="favourites-only" data-place="${place}" data-on="${!isOn}" aria-pressed="${isOn}" aria-label="${label}" title="${label}">${iconSvg(isOn ? 'starFill' : 'star', 16)}</button>${control}</span>`;
}

/** What the list says when the star leaves nothing. `how` is the way to star, for who has no favourites. */
export function renderFavouritesEmpty(place, text, { how = '', isSearch = false } = {}) {
  return `<div class="empty-state sf-empty" data-favourites-empty><p>${text}</p>${how ? `<p>${how}</p>` : ''}<div class="empty-actions">${isSearch ? '<button type="button" class="empty-link" data-action="clear-search">Clear search</button>' : ''}<button type="button" class="empty-link" data-action="favourites-only" data-place="${place}" data-on="false">Show all</button></div></div>`;
}
