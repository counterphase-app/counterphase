import { notesOf } from '../../places/saved/itemNotes.js';
import { ownItems } from '../../places/saved/own.js';

const matches = (fields, query) => fields.some((text) => String(text ?? '').toLowerCase().includes(query));

/** The groups shown in Saved, newest first. Whole-item notes appear before passages in each group. */
export function savedHighlightGroups(state) {
  const query = state.query.trim().toLowerCase();
  const items = new Map(state.items.map((item) => [item.id, item]));
  const own = new Map(ownItems(state).filter(({ id }) => !items.has(id)).map((item) => [item.id, item]));
  const entries = state.highlights
    .filter((one) => matches([one.quote, one.note, one.title, one.source], query))
    .map((highlight) => ({ id: highlight.item, at: highlight.at, highlight }));
  for (const item of [...state.items, ...own.values()]) {
    if (item.kind === 'note') continue;
    const notes = notesOf(item).map((text, index) => ({ text, index }))
      .filter(({ text }) => matches([text, item.title, item.sourceLabel], query));
    if (notes.length) entries.push({ id: item.id, at: item.noteUpdatedAt || item.publishedAt || 0, notes });
  }
  entries.sort((a, b) => b.at - a.at);
  const groups = new Map();
  for (const { id, highlight, notes } of entries) {
    if (!groups.has(id)) {
      const item = items.get(id);
      groups.set(id, {
        id, item,
        title: highlight?.title || item?.title || own.get(id)?.title,
        source: own.get(id)?.sourceLabel || highlight?.source || item?.sourceLabel,
        url: item?.sourceUrl || own.get(id)?.sourceUrl || highlight?.url,
        ...(own.has(id) ? { own: own.get(id) } : {}),
        notes: [], highlights: [],
      });
    }
    const group = groups.get(id);
    if (highlight) {
      group.highlights.push(highlight);
      group.url ||= highlight.url;
    } else {
      group.notes = notes;
    }
  }
  return [...groups.values()];
}
