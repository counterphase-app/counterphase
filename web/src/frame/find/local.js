/** Ordinary matches in what the page itself has: for the demo, and when the server does not answer. */
import { fitsFilters, readAsk } from '../../shared/find/ask.js';
import { indexOf, order, rankNames } from '../../shared/find/engine.js';
import { otherNames } from '../../shared/find/shortNames.js';

const MAX_SHOWN = 30;
let made = { items: null, index: null, byId: new Map() };

function indexFor(items) {
  if (made.items === items) return made;
  const entries = items.map((item) => ({
    id: item.id, kind: item.kind, title: item.title, author: item.author || '', source: item.sourceLabel || '', at: item.publishedAt || 0, saved: item.saved, isHere: true,
    hasNote: Boolean(item.userNote?.trim()),
    noteMatch: item.userNote?.trim() ? item.userNote.trim().split(/\n[^\S\n]*\n\s*/)[0].replace(/\s+/g, ' ').slice(0, 120) : '',
    note: [...(item.chips || []).map(({ label }) => label), item.userNote].filter(Boolean).join(' '), text: [item.gist, item.body].join(' '), ...(item.private ? { isPrivate: true } : {}),
  }));
  made = { items, byId: new Map(entries.map((entry) => [entry.id, entry])), index: indexOf(entries.map((entry) => ({ ...entry, author: `${entry.author} ${entry.source}` }))) };
  return made;
}

/** The same answer as that of the server. @param {any[]} items @param {string} query @param {any[]} off */
export function findHere(items, query, off) {
  const { index, byId } = indexFor(items);
  const ask = readAsk(query, { off });
  const read = (id) => byId.get(id) || null;
  const results = ask.words.length
    ? order(rankNames([index], ask.words, otherNames(ask.words.map(({ word }) => word), ask.text)), read, { text: ask.text, words: ask.words.map(({ word }) => word), now: Date.now(), limit: MAX_SHOWN, fits: (entry) => fitsFilters(ask, entry) })
    : ask.filters.length ? [...byId.values()].filter((entry) => fitsFilters(ask, entry)).sort((a, b) => b.at - a.at).slice(0, MAX_SHOWN) : [];
  return { query, results, words: ask.words.map(({ word }) => word), filters: ask.filters.map(({ id, label, typed }) => ({ id, label, typed })), isVague: false };
}
