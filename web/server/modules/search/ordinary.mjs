/**
 * Ordinary matches, at once and without any AI: items, notes, what the person used in the last year, and what the other
 * features let them find. Everything here goes through the person's door and only to the person.
 */
import { FEED_PARTS } from '../../../src/frame/placeList.js';
import { filterOf, fitsFilters, isDescription, readAsk } from '../../../src/shared/find/ask.js';
import { indexOf, order, rankNames } from '../../../src/shared/find/engine.js';
import { otherNames } from '../../../src/shared/find/shortNames.js';
import { wordsIn } from '../../../src/shared/find/words.js';

const MAX_SHOWN = 30;
/** Some of the best are the same conversation or the same event. */
const MAX_ORDERED = 90;
/** With this much of the question, a match is probably what was meant. */
const MOSTLY = 0.6;
/** The lines that an AI wrote about items are read again after this, behind the answer. */
const LINES_FRESH_MS = 30_000;
const FILTER_IDS = ['kind', 'from', 'when', 'used'];

/** @param {import('../../contract.mjs').ModuleContext} ctx */
export function createOrdinary({ doors, listView, listFindable, now }) {
  const door = doors.person;
  /** Indexes in memory, each with the key that it was made for. */
  const made = new Map();
  function keep(name, key, make) {
    const one = made.get(name);
    if (one?.key === key) return one.value;
    const value = make();
    made.set(name, { key, value });
    return value;
  }
  /** What the list shows under a title is not in the item itself. */
  let lines = { key: '', at: -Infinity, byId: new Map(), index: indexOf([]) };
  let reading = null;
  function readLines() {
    const key = door.revision();
    if (lines.key === key || performance.now() - lines.at < LINES_FRESH_MS) return Promise.resolve();
    reading ||= listView(door)
      .then((items) => {
        const entries = items.filter(({ gist, chips }) => gist || chips?.length).map(({ id, gist = '', chips = [] }) => ({ id, note: chips.map(({ label }) => label).join(' '), text: gist }));
        lines = { key, at: performance.now(), byId: new Map(entries.map((entry) => [entry.id, entry])), index: indexOf(entries) };
      })
      .catch(() => {})
      .finally(() => (reading = null));
    return reading;
  }

  /** The names of feeds are not in the items, so they are looked up by themselves. */
  function sourcesOf(entries) {
    const names = new Map();
    for (const { id, source } of entries.values()) if (source) names.set(source, [...(names.get(source) || []), id]);
    const index = indexOf([...names.keys()].map((name) => ({ id: name, author: name })));
    const isName = (word) => [...names.keys()].some((name) => wordsIn(name).includes(word));
    return {
      isName,
      index: { size: 0, lookup: (word, isLast) => new Map([...index.lookup(word, isLast)].flatMap(([name, weight]) => names.get(name).map((id) => [id, weight]))) },
    };
  }

  function open(zone) {
    const all = door.listAll();
    const gone = [...all.values()].filter(({ isHere }) => !isHere);
    const goneIndex = keep('gone', `${gone.length} ${gone.filter(({ summary }) => summary).length} ${Math.max(0, ...gone.slice(-500).map(({ usedAt = 0 }) => usedAt))} ${gone[0]?.id}`, () => indexOf(gone.map(({ id, title, author, source, summary }) => ({ id, title, author: `${author} ${source}`, text: summary }))));
    const sources = keep('sources', all, () => sourcesOf(all));
    const parts = listFindable({ zone }).map(({ id, findable }) => {
      if (findable.index) return findable;
      const { entries, events, index } = keep(id, findable.key, () => {
        const list = findable.list();
        return { entries: new Map(list.map((entry) => [entry.id, entry])), events: new Set(list.flatMap(({ times = [] }) => times.map(({ event }) => event))), index: indexOf(list.map((entry) => ({ ...entry, author: `${entry.author || ''} ${entry.source || ''}` }))) };
      });
      return { index, read: (one) => entries.get(one) || null, entries, events, isPrivate: (one) => entries.has(one) && Boolean(findable.isPrivate?.(one)) };
    });
    function read(id) {
      const entry = all.get(id);
      // An event that is also an item is shown once, as the calendar has it.
      if (entry?.event && parts.some(({ events }) => events?.has(entry.event))) return null;
      const more = parts.map((part) => part.read(id)).find(Boolean);
      if (!entry && !more) return null;
      const line = lines.byId.get(id)?.text;
      const itemNote = entry?.isHere ? door.getItem?.(id)?.state?.userNote || '' : '';
      // A highlight on an item that is gone, or a note on one of a removed account: the person's own words are left.
      const isSourceGone = Boolean(more?.isSourceGone || (more?.item && !all.get(more.item)?.isHere));
      return { ...entry, ...more, ...(line ? { line } : {}), ...(itemNote ? { hasNote: true } : {}), ...(isSourceGone ? { isSourceGone } : {}), isHere: entry ? entry.isHere : true };
    }
    const isName = (name) => wordsIn(name).filter((word) => word !== 'the').every((word) => door.words.isName(word) || sources.isName(word) || parts.some((part) => part.isName?.(word)));
    /** Only asked of what is shown. A highlight is as private as what it is from. */
    const isPrivate = ({ id, item, private: mark }) => Boolean(mark || all.get(item)?.private || parts.some((part) => part.isPrivate?.(id)));
    return { all, parts, read, isName, isPrivate, indexes: [door.words, sources.index, goneIndex, lines.index, ...parts.map(({ index }) => index)] };
  }

  /** A series of events has the time that was asked for. */
  function atTime(entry, when) {
    const time = when && entry.times?.find(({ at }) => at >= when.from && at < when.until);
    return time ? { ...entry, ...time } : entry;
  }

  /** The best of each conversation. */
  function once(entries) {
    const seen = new Set();
    return entries.filter((entry) => {
      const key = entry.conversation ? `${entry.account} ${entry.conversation}` : entry.event || entry.id;
      return !seen.has(key) && seen.add(key);
    });
  }

  function look(ask, { read, indexes, all, parts }) {
    const when = filterOf(ask, 'when');
    const readFit = (id) => {
      const entry = read(id);
      return entry && atTime(entry, when);
    };
    const fits = (entry) => fitsFilters(ask, entry);
    if (ask.words.length) {
      const others = otherNames(ask.words.map(({ word }) => word), ask.text);
      const found = once(order(rankNames(indexes, ask.words, others), readFit, { text: ask.text, words: ask.words.map(({ word }) => word), now: now(), limit: MAX_ORDERED, fits }));
      // “That video about a joiner I half watched last month” says enough without the joiner.
      if (found.length || (ask.filters.length < 2 && !filterOf(ask, 'used'))) return found;
    }
    if (!ask.filters.length) return [];
    const ids = [...all.keys(), ...parts.flatMap(({ entries }) => [...(entries?.keys() || [])])];
    const isUse = Boolean(filterOf(ask, 'used'));
    const timeOf = ({ usedAt, at }) => (isUse && usedAt) || at;
    return once(ids.map(readFit).filter((entry) => entry && fits(entry)).sort((a, b) => timeOf(b) - timeOf(a)).slice(0, MAX_ORDERED)).map((entry) => ({ ...entry, isWhole: !ask.words.length, isStrong: false, part: ask.words.length ? 0 : 1 }));
  }

  /**
   * @param {{ query: string, off?: string[], zone?: string }} question   `off` are filters that the person took away
   */
  function find({ query, off = [], zone }) {
    const place = open(zone);
    const options = { now: now(), off: /** @type {any} */ (off.filter((id) => FILTER_IDS.includes(id))), isName: place.isName };
    let ask = readAsk(query, options);
    let found = look(ask, place);
    // “Letter” can be a mail, and also the subject. What was read into the question must not hide everything.
    if (!found.length && filterOf(ask, 'kind')) {
      const wider = readAsk(query, { ...options, isKindAWord: true });
      for (const other of [wider, { ...ask, filters: ask.filters.filter(({ id }) => id !== 'kind') }]) {
        const more = found.length ? [] : look(other, place);
        if (more.length) [ask, found] = [other, more];
      }
    }
    const queryWords = ask.words.map(({ word }) => word);
    const noteMatchOf = ({ id, ownNote }) => {
      const raw = ownNote || door.getItem?.(id)?.state?.userNote || '';
      if (!raw.trim()) return '';
      const notes = raw.split(/\n[^\S\n]*\n\s*/).map((part) => part.trim()).filter(Boolean);
      if (!queryWords.length) return notes[0] || '';
      const hit = notes.find((part) => {
        const tokens = wordsIn(part);
        return queryWords.some((word) => tokens.some((token) => token === word || token.startsWith(word)));
      });
      return hit ? hit.replace(/\s+/g, ' ').slice(0, 120) : '';
    };
    const results = found.slice(0, MAX_SHOWN).map((entry) => {
      const noteMatch = entry.hasNote ? noteMatchOf(entry) : '';
      return { ...entry, ...(noteMatch ? { noteMatch } : {}), isPrivate: place.isPrivate(entry) };
    });
    const hasStrong = results.some(({ isStrong }) => isStrong);
    return {
      ask, results,
      /** A question that describes something, or that the words alone do not answer. Never when a private thing answers it. */
      isVague: ask.words.length > 0 && ask.text.length > 5 && !results.some((entry) => entry.isPrivate && (entry.isStrong || entry.part >= MOSTLY)) && (isDescription(ask) ? !(hasStrong && results[0].isStrong && ask.plain.length < 6) : !hasStrong && ask.plain.length > 1),
    };
  }

  return {
    find,
    /** The entries themselves, as the person's door has them now. */
    open,
    once,
    /** Reads the words and lines before the first letter is typed. */
    async warm(zone) {
      door.words.warm();
      await readLines();
      open(zone).parts.forEach((part) => part.warm?.());
    },
    readLines,
  };
}

/** Rank only Feed items available to this Ask turn, using Find's local word matching. */
export async function findFeed(ctx, door, query, { only, exclude }) {
  const included = only && new Set(only);
  const excluded = new Set(exclude);
  const separate = new Set(ctx.store.choices.modules().filter(({ ownTab }) => ownTab).map(({ id }) => id));
  const kinds = new Set(FEED_PARTS.filter(({ module }) => !separate.has(module)).map(({ section }) => section));
  const entries = new Map();
  for (const { id, kind, sourceLabel, userNote } of await ctx.listView(door)) {
    if (!kinds.has(kind) || excluded.has(id) || (included && !included.has(id))) continue;
    const item = door.getItem(id);
    if (!item) continue;
    const { title, author, publishedAt, body, excerpt } = item;
    entries.set(id, { id, title, author: [author, sourceLabel].filter(Boolean).join(' '), at: publishedAt,
      text: body?.includes(excerpt) ? body : [excerpt, body].filter(Boolean).join('\n'), note: userNote });
  }
  const words = [...new Set(wordsIn(query))];
  const ranked = rankNames([indexOf([...entries.values()])], words.map((word) => ({ word })), otherNames(words, query));
  // A hit for only one word in a multiword topic can be about something else.
  for (const [id, { part }] of ranked) if (part <= 0.999) ranked.delete(id);
  const results = order(ranked, (id) => entries.get(id), {
    text: query, words, now: ctx.now(), limit: MAX_SHOWN + 1, depth: ranked.size,
  });
  return { ids: results.slice(0, MAX_SHOWN).map(({ id }) => id), hasMore: results.length > MAX_SHOWN };
}
