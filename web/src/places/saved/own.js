/** What the person saved or wrote on something of an account or source that they removed. Only the title and their words are left. */

export const FROM_REMOVED = 'From a removed account';

/** As the lists show it. It cannot be opened: the item itself is gone. */
const asItem = ({ id, title, kind, source, url, note, noteUpdatedAt, saved, publishedAt, removedAt }) => ({
  id, title, kind, author: '', sourceLabel: source || FROM_REMOVED, publishedAt, savedAt: publishedAt, removedAt,
  ...(url ? { sourceUrl: url } : {}), ...(note ? { userNote: note } : {}), ...(noteUpdatedAt ? { noteUpdatedAt } : {}), ...(saved ? { saved: true } : {}),
  isGone: true, isFromRemoved: true,
});

/** @param {any} state */
export const ownItems = (state) => (state.server?.keep?.own || []).map(asItem);
/** @param {any} state @param {string} id */
export const ownOf = (state, id) => ownItems(state).find((one) => one.id === id);
