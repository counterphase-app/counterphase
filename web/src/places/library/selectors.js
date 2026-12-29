/**
 * One local store read path for all four Library tabs (Saved, Notes & highlights, In progress, History).
 * Reads only in-memory state (and local device history when present); never touches the network.
 */
import { isFeedItem } from '../feed/edition.js';
import { notesOf } from '../saved/itemNotes.js';
import { ownItems } from '../saved/own.js';
import { groupHistoryByDay, historyAt, mediaHistoryItems, mediaInProgress } from '../saved/inProgress.js';
import { savedHighlightGroups } from '../../reader/highlights/groups.js';
import { hasPlayable, itemType } from '../../shared/itemType.js';
import { matchesQuery } from '../../shared/lists.js';

export const LIBRARY_TABS = Object.freeze([
  { id: 'saved', label: 'Saved' },
  { id: 'notes', label: 'Notes & highlights' },
  { id: 'in-progress', label: 'In progress' },
  { id: 'history', label: 'History' },
]);

export const SAVED_KINDS = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'reading', label: 'Articles' },
  { id: 'mail', label: 'Mail' },
  { id: 'podcast', label: 'Podcasts' },
  { id: 'video', label: 'Videos' },
  { id: 'social', label: 'Posts' },
]);

/** The full text stays on the server, which says in which items the words stand. */
const matcherOf = (state, q) => {
  const inBody = state.bodyMatches?.query === q ? state.bodyMatches.ids : null;
  return (item) => matchesQuery(item, q, inBody);
};

/** Map an item to one of the five Saved filter kinds. */
export function savedKindOf(item) {
  if (!item) return 'reading';
  if (item.kind === 'mail') return 'mail';
  if (item.kind === 'podcast') return 'podcast';
  if (item.kind === 'video') return 'video';
  if (item.kind === 'social') return 'social';
  const type = itemType(item);
  if (type === 'post') return 'social';
  if (type === 'podcast' || type === 'video') return type;
  return 'reading';
}

/**
 * All saved items from Feed and Mail (including items marked Done/archived while still saved), newest first.
 * Deduplicates mail in state.items and server.mail.readLater.
 */
export function savedItems(state, { kind = 'all', query = '' } = {}) {
  const byId = new Map();
  for (const item of state.items || []) {
    if (!item || item.hiddenBy || item.kind === 'note') continue;
    if (item.saved && (isFeedItem(item) || item.kind === 'mail')) {
      byId.set(item.id, item);
    }
  }
  for (const mail of state.server?.mail?.readLater || []) {
    if (!mail || mail.hiddenBy) continue;
    const existing = byId.get(mail.id);
    byId.set(mail.id, existing ? { ...existing, saved: true } : { ...mail, saved: true });
  }
  for (const item of ownItems(state)) if (item.saved && !byId.has(item.id)) byId.set(item.id, item);
  const q = String(query || '').trim().toLowerCase();
  let list = [...byId.values()];
  if (kind && kind !== 'all') list = list.filter((item) => savedKindOf(item) === kind);
  if (q) list = list.filter(matcherOf(state, q));
  return list.sort((a, b) => {
    const timeA = a.savedAt || a.publishedAt || 0;
    const timeB = b.savedAt || b.publishedAt || 0;
    return timeB - timeA || String(a.id).localeCompare(String(b.id));
  });
}

/** Counts per kind for the Saved filter bar (ignoring current kind filter, respecting query). */
export function savedKindCounts(state, { query = '' } = {}) {
  const all = savedItems(state, { kind: 'all', query });
  const counts = { all: all.length, reading: 0, mail: 0, podcast: 0, video: 0, social: 0 };
  for (const item of all) {
    const k = savedKindOf(item);
    if (k in counts) counts[k] += 1;
  }
  return counts;
}

/** The notes that the person wrote on their own, not about an item: all of them, newest first. */
export function ownNotes(state, { query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const at = (note) => note.updatedAt || note.publishedAt || 0;
  return (state.items || [])
    .filter((item) => item?.kind === 'note' && !item.hiddenBy)
    .filter((item) => !q || matchesQuery(item, q) || String(item.body || '').toLowerCase().includes(q))
    .sort((a, b) => at(b) - at(a) || (a.sortOrder || 0) - (b.sortOrder || 0));
}

/** Items with notes or highlights, grouped one entry per item, newest activity first. */
export function libraryNoteGroups(state) {
  return savedHighlightGroups(state);
}

/** Started, unfinished podcasts and videos, most recent first. A half-read text keeps its place, but is not in here. */
export function libraryInProgressItems(state, { query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const list = mediaInProgress(state.items || []).filter((item) => !state.isServerMode || hasPlayable(item));
  return q ? list.filter(matcherOf(state, q)) : list;
}

/** Device-local history of opened, played, or watched items, grouped by day. */
export function libraryHistoryItems(state, { query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const byId = new Map();
  // 1. Media playback history from items in store.
  for (const item of mediaHistoryItems(state.items || [])) {
    byId.set(item.id, { item, at: historyAt(item) });
  }
  // 2. Local device history entries (opened articles, mail, played/watched media).
  const mails = [...Object.values(state.mail?.lists || {}).flatMap(({ items }) => items || []), ...(state.server?.mail?.readLater || [])];
  const itemMap = new Map([...mails, ...(state.items || [])].map((i) => [i.id, i]));
  for (const entry of state.libraryHistory || []) {
    if (!entry?.id) continue;
    // What is no longer kept here still has its title and address.
    const live = itemMap.get(entry.id) || (entry.snapshot && { ...entry.snapshot, isGone: true });
    if (!live || live.hiddenBy) continue;
    const prev = byId.get(entry.id);
    const at = Math.max(prev?.at || 0, entry.at || 0);
    byId.set(entry.id, { item: live, at, entry });
  }
  const matches = matcherOf(state, q);
  return [...byId.values()]
    .filter(({ item }) => !q || matches(item))
    .sort((a, b) => b.at - a.at || String(a.item.id).localeCompare(String(b.item.id)));
}

export function libraryHistoryGroups(state, { query = '', now = Date.now() } = {}) {
  const entries = libraryHistoryItems(state, { query });
  const at = new Map(entries.map((entry) => [entry.item, entry.at]));
  return groupHistoryByDay(entries.map(({ item }) => item), now, (item) => at.get(item));
}

/** Live counts for all four Library tabs from the single local read path. */
export function libraryCounts(state) {
  const saved = savedItems(state).length;
  const notedIds = new Set();
  for (const item of state.items || []) {
    if (item && item.kind !== 'note' && notesOf(item).length) notedIds.add(item.id);
  }
  for (const item of ownItems(state)) if (notesOf(item).length) notedIds.add(item.id);
  for (const hl of state.highlights || []) if (hl?.item) notedIds.add(hl.item);
  const inProgress = libraryInProgressItems(state).length;
  const history = libraryHistoryItems(state).length;
  return { saved, notes: notedIds.size + ownNotes(state).length, inProgress, history };
}

/** Items in keyboard navigation order for the currently active Library tab. */
export function libraryVisibleItems(state) {
  const tab = state.libraryTab || 'saved';
  const query = state.query || '';
  if (tab === 'saved') return savedItems(state, { kind: state.libraryKind || 'all', query }).filter((item) => !item.isGone);
  if (tab === 'notes') {
    const byId = new Map((state.items || []).map((i) => [i.id, i]));
    return [...ownNotes(state, { query }), ...libraryNoteGroups(state).map(({ id }) => byId.get(id)).filter(Boolean)];
  }
  if (tab === 'in-progress') return libraryInProgressItems(state, { query });
  if (tab === 'history') return libraryHistoryItems(state, { query }).map(({ item }) => item).filter((item) => !item.isGone);
  return [];
}
