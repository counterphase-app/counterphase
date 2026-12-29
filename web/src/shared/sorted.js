/**
 * Whether the model has sorted an item yet. The lists only present sorted items as sorted;
 * the rest wait under "Not sorted yet". The server says who placed each item (docs/SORTING-STATUS.md):
 * `item.sortState` for the Feed and `item.mail.sortState` for Mail. Without that field (an older server,
 * the agents' door, a snapshot file) the earlier signs stand in.
 */

/** Placed by the model, a certain local rule, or an earlier result that still holds. */
const SORTED = new Set(['model', 'rules', 'kept']);
/** Placed by the simple order or local rules until the model answers, not placed yet, or refused by the model. */
const UNSORTED = new Set(['provisional', 'pending', 'skipped']);

/**
 * What the lists do with an item: `sorted`, `unsorted` (under "Not sorted yet"), `outside` (older than the
 * window or answered: never waits, never in the top tiers) or `private` (listed as before, never counted as unsorted).
 * @returns {'sorted' | 'unsorted' | 'outside' | 'private'}
 */
export function sortPlaceOf(state, legacy, { sortingOff = false } = {}) {
  if (SORTED.has(state)) return 'sorted';
  // With sorting off nothing will come: the simple order and local rules are the final place.
  if (UNSORTED.has(state)) return sortingOff ? 'sorted' : 'unsorted';
  if (state === 'outside') return 'outside';
  if (state === 'private') return 'private';
  return legacy ? 'sorted' : 'unsorted';
}

/** Where a Feed item goes. `sortingOff`: the Feed sorting job is `off`. */
export function feedSortPlace(item, options) {
  if (!item) return 'unsorted';
  if (item.private || item.localLabel?.localOnly) return 'private';
  return sortPlaceOf(item.sortState, Number.isFinite(item.sortedByAgentAt), options);
}

/** Where a Mail conversation goes. `sortingOff`: the Mail sorting job is `off`. */
export function mailSortPlace(conv, options) {
  if (!conv) return 'unsorted';
  if (conv.private || conv.localLabel?.localOnly) return 'private';
  const state = conv.mail?.sortState;
  if (state === undefined && conv.mail?.isAnswered) return 'outside';
  return sortPlaceOf(state, Boolean(conv.mail?.group || conv.mail?.lane), options);
}

/** A Feed item is sorted unless it waits under "Not sorted yet". */
export function isSortedItem(item, options) {
  return feedSortPlace(item, options) !== 'unsorted';
}

/** A Mail conversation is sorted unless it waits under "Not sorted yet". Private and answered mail never waits. */
export function isSortedConversation(conv, options) {
  return mailSortPlace(conv, options) !== 'unsorted';
}

/** Whether a sorting job says that nothing will be sorted, so nothing waits. */
export const isSortingOff = (job) => job?.state === 'off';
