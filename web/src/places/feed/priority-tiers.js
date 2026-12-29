import { FOLD } from '../../shared/archivePlace.js';
import { disclosureOpen, feedSectionOpen } from '../../frame/view.js';
import { agedLast, feedDecisions, LEADS, orderGroupWithFavourites, PICKS } from '../../shared/feed-decision.js';
import { newestFirst } from './stories.js';
import { feedFilterKey } from './sourceFilter.js';

/** Cards under "Don’t miss": one lead card and two smaller ones. */
export const FIRST_CAP = LEADS;
/** Rows under "Worth knowing" on Standard. */
export const KNOWING_CAP = PICKS.balanced;
/** From this many items below an empty top, the empty top is a fault, not a quiet day. */
export const EMPTY_TOP_FAULT = 40;
/** Rows of "Not sorted yet" shown before "Show all N". */
export const UNSORTED_SHOWN = 5;
/** Rows of Other good choices and Lower priority drawn before "Show all N": a long list is never drawn at once. */
export const FOLDED_SHOWN = 30;

/**
 * Split the Feed into its Priority sections from the one decision per story (shared/feed-decision.js): the server's,
 * sent as `feedPlace`, or the same rule run here when there is none.
 * - Don’t miss (`first`): at most three leads, each with the reason it is there.
 * - Worth knowing (`knowing`): a few more varied picks, or while nothing is sorted the newest of a few followed sources.
 * - Other good choices (`more`): the rest of the good ones.
 * - Lower priority (`lower`): weak items, what the person put aside, private items and items older than the window.
 * - Not sorted yet (`unsorted`): newest first.
 * `interests` is no longer used here: the server's evidence and the model's reason carry it.
 * @returns {{ first: Array<{ item: object, importance: object }>, knowing: object[], more: object[], lower: object[], unsorted: object[], reasons: Map<string, string> }}
 */
export function priorityTiers(items, _interests = [], { sortingOff = false, amount = 'balanced', favourites, favouritesRankHigher = true, keepDays } = {}) {
  const decisions = feedDecisions(items, { sortingOff, amount, favourites, favouritesRankHigher, keepDays });
  const rankOf = (item) => decisions.get(item.id)?.rank ?? Infinity;
  const ordered = [...items].sort((a, b) => rankOf(a) - rankOf(b));
  const tiers = { first: [], knowing: [], more: [], lower: [], unsorted: [], reasons: new Map() };
  const outside = [];
  for (const item of ordered) {
    const decision = decisions.get(item.id) || { place: 'lower' };
    if (decision.place === 'lead') {
      tiers.first.push({ item, importance: { tier: 'first', ...(decision.reason ? { reason: decision.reason } : {}), ...(decision.older ? { older: decision.older } : {}) } });
    } else if (decision.place === 'pick') {
      tiers.knowing.push(item);
      if (decision.reason) tiers.reasons.set(item.id, decision.reason);
    }
    else if (decision.place === 'more') tiers.more.push(item);
    else if (decision.place === 'waiting') tiers.unsorted.push(item);
    else (decision.outside ? outside : tiers.lower).push(item);
  }
  if (favouritesRankHigher !== false && (Array.isArray(favourites) ? favourites.length : favourites?.size)) {
    const liftOpts = { favourites, favouritesRankHigher };
    const firstById = new Map(tiers.first.map((entry) => [entry.item.id, entry]));
    tiers.first = orderGroupWithFavourites(tiers.first.map(({ item }) => item), liftOpts).map((item) => firstById.get(item.id));
    tiers.knowing = agedLast(orderGroupWithFavourites(tiers.knowing, liftOpts), (item) => decisions.get(item.id));
    tiers.more = orderGroupWithFavourites(tiers.more, liftOpts);
    tiers.lower = orderGroupWithFavourites(tiers.lower, liftOpts);
  }
  tiers.lower.push(...outside);
  tiers.unsorted.sort(newestFirst);
  return tiers;
}

/** The decision's reason for an item in the top, for its row. */
export function reasonInTop(items, item, options) {
  return feedDecisions(items, options).get(item.id)?.reason || '';
}

/**
 * Where the Priority Feed shows things without a click: the item at the top, and what sits in a folded group
 * (Other good choices, Lower priority). A selection made for the person belongs at the top; one in a folded group
 * opened that group and scrolled the list to the middle on the first visit (Test 6).
 */
export function priorityPlaces(items, options) {
  return renderedPriorityPlaces(priorityTiers(items, [], options));
}

export function renderedPriorityPlaces(tiers) {
  const { first, knowing, more, lower, unsorted } = tiers;
  return {
    top: first[0]?.item || knowing[0] || unsorted[0] || more[0] || lower[0] || null,
    folded: new Set([...more, ...lower].map(({ id }) => id)),
    /** The rows in the order they stand on the page, for the next and previous item. */
    order: [...first.map(({ item }) => item), ...knowing, ...more, ...lower, ...unsorted],
    tiers: { first, knowing, more, lower, unsorted },
  };
}

/**
 * The rows as the Priority Feed shows them, top to bottom: matching `story-view.js` folds and caps.
 * With `folds`, a closed `<details>` leaves a `FOLD` in its place so removal never jumps into a closed section.
 * With `slideUp`, items waiting behind "Show all N" follow the shown rows so archiving the last shown row moves to the one sliding up.
 * With `headers`, the bar of each section is in its place too, as `{ header, isOpen, items }`, for moving with the keys.
 */
export function shownPriorityFeedRows(state, tiers, { folds = false, slideUp = false, headers = false } = {}) {
  const { first = [], knowing = [], more = [], lower = [], unsorted = [] } = tiers || {};
  const fold = folds ? [FOLD] : [];
  const hasSelected = (list) => list.some((item) => item.id === state.selectedId);
  const capped = (list, key) => {
    const whole = state.view?.whole?.includes?.(key);
    const selected = list.findIndex((item) => item.id === state.selectedId) + 1;
    const shown = whole ? list : list.slice(0, Math.max(FOLDED_SHOWN, selected));
    return slideUp ? [...shown, ...list.slice(shown.length)] : shown;
  };
  const section = (list, header, key) => {
    if (!list.length) return [];
    const isOpen = feedSectionOpen(state, header, list);
    return [...(headers ? [{ header, isOpen, items: list }] : []), ...(isOpen ? capped(list, key) : fold)];
  };
  const moreRows = section(more, 'feed-show-more', 'feed:show-more');
  const lowerRows = section(lower, 'feed-lower-priority', 'feed:lower');
  const shownUnsorted = unsorted.slice(0, UNSORTED_SHOWN);
  const moreUnsorted = unsorted.slice(UNSORTED_SHOWN);
  const unsortedRows = !unsorted.length ? [] : [
    ...shownUnsorted,
    ...(!moreUnsorted.length ? []
      : disclosureOpen(state, 'feed-not-sorted-more', hasSelected(moreUnsorted))
        ? moreUnsorted
        : slideUp ? [...moreUnsorted, ...fold] : fold),
  ];
  return [
    ...first.map(({ item }) => item),
    ...knowing,
    ...moreRows,
    ...lowerRows,
    ...unsortedRows,
  ];
}

export function feedHoldScope(state, sorting) {
  return JSON.stringify([state.statusFilter, feedFilterKey(state), sorting.amount, sorting.favourites,
    sorting.favouritesRankHigher, sorting.sortingOff]);
}
