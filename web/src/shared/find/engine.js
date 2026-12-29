/**
 * Ordinary matches. The same rules for the page alone and for the server, which looks in its database instead.
 *
 * An index answers one question: `lookup(word, isLast)` gives for every entry that has the word, or another form of it, how
 * much that says. The rarest words count most, and an entry with every word comes before one with some of them.
 */
import { compare, fold, openVocabulary, QUALITY, wordsIn } from './words.js';

/** How much a word says by where it stands. */
export const FIELDS = Object.freeze({ title: 1, author: 0.8, note: 0.6, text: 0.35 });
const FIELD_NAMES = Object.keys(FIELDS);
/** With fewer of the words, by weight, it is not a match. In a description most words are the person's own, so there one good word is enough. */
const LEAST_PART = 0.28;
/** Beside something that has every word of a short question, a match with less than half says nothing. */
const HALF = 0.5;
const DAY_MS = 86_400_000;

/** @typedef {{ size: number, lookup: (word: string, isLast: boolean) => Map<string, number> }} Index */

/** The best of several, by id. */
export function keepBest(all, id, weight) {
  if (!(all.get(id) >= weight)) all.set(id, weight);
}

/** An index of entries in memory. @param {{ id: string, title?: string, author?: string, note?: string, text?: string }[]} entries @returns {Index} */
export function indexOf(entries) {
  /** word -> id -> the weight of the best place */
  const places = new Map();
  for (const entry of entries) {
    for (const name of FIELD_NAMES) {
      for (const word of new Set(wordsIn(entry[name]))) {
        const of = places.get(word) || new Map();
        places.set(word, of);
        keepBest(of, entry.id, FIELDS[name]);
      }
    }
  }
  const vocabulary = openVocabulary([...places.keys()]);
  return {
    size: entries.length,
    lookup(word, isLast) {
      const found = new Map();
      const add = (words, quality) => words.forEach((one) => places.get(one)?.forEach((weight, id) => keepBest(found, id, weight * quality)));
      add([word], QUALITY.exact);
      add(vocabulary.forms(word), QUALITY.form);
      if (isLast || word.length >= 4) add(vocabulary.startsWith(word), isLast ? QUALITY.form : QUALITY.start);
      if (!found.size) add(vocabulary.near(word), QUALITY.near);
      return found;
    },
  };
}

/** The other name of a thing says nearly as much as the one that was typed. */
const OTHER_NAME = 0.8;

/**
 * Like `rank`, and also what calls the same thing by another name, see shortNames.js. Such an entry counts by where the name
 * stands, as if the person had typed it.
 * @param {Index[]} indexes @param {{ word: string, isLast?: boolean, share?: number }[]} words @param {string[][]} others
 */
export function rankNames(indexes, words, others) {
  const found = rank(indexes, words);
  const worthOf = (word) => {
    const ids = new Set(indexes.flatMap((index) => [...index.lookup(word, false).keys()]));
    return Math.log(1 + (indexes.reduce((sum, { size }) => sum + size, 0) + 1) / (ids.size + 1));
  };
  const own = others.length ? words.reduce((sum, { word }) => sum + worthOf(word), 0) : 0;
  for (const other of others) {
    const total = other.reduce((sum, word) => sum + worthOf(word), 0);
    rank(indexes, other.map((word) => ({ word }))).forEach(({ score, part }, id) => {
      if (part < 0.999) return;
      const named = { score: (score / total) * own * OTHER_NAME, part: 1 };
      const known = found.get(id);
      if (!known || known.part < 0.999 || known.score < named.score) found.set(id, named);
    });
  }
  return found;
}

/**
 * @param {Index[]} indexes   An entry can be in several, with other text in each
 * @param {{ word: string, isLast?: boolean, share?: number }[]} words   `share` is less than 1 for a word that the person did not type
 * @returns {Map<string, { score: number, part: number }>}   `part` is how much of the question it has, from 0 to 1
 */
export function rank(indexes, words) {
  const size = indexes.reduce((sum, index) => sum + index.size, 0);
  const found = new Map();
  let total = 0;
  let known = 0;
  for (const { word, isLast = false, share = 1 } of words) {
    const hits = new Map();
    for (const index of indexes) index.lookup(word, isLast).forEach((weight, id) => keepBest(hits, id, weight));
    // An error is only looked for where the word itself is nowhere.
    if ([...hits.values()].some((weight) => weight > QUALITY.near)) hits.forEach((weight, id) => weight <= FIELDS.text * QUALITY.near && hits.delete(id));
    if (!hits.size) continue;
    known += 1;
    const worth = Math.log(1 + (size + 1) / (hits.size + 1)) * share;
    total += worth;
    hits.forEach((weight, id) => {
      const one = found.get(id) || { score: 0, part: 0 };
      found.set(id, { score: one.score + worth * weight, part: one.part + worth });
    });
  }
  // A word that is nowhere counts like the others do: it can be the one that the person remembers wrongly.
  if (known) total *= words.length / known;
  found.forEach((one) => (one.part = total ? one.part / total : 0));
  return found;
}

/** What is new counts a little more, so that of two equal matches the latest is first. */
const freshness = (at, now) => 1 + 0.15 * Math.exp(-Math.abs(now - at) / (45 * DAY_MS));

/**
 * The order of ordinary matches: everything with all the words, and with few of those also what has most of them.
 * @template {{ id: string, title: string, at: number, status?: string }} Entry
 * @param {Map<string, { score: number, part: number }>} found
 * @param {(id: string) => Entry | null} read
 * @param {{ text: string, words: string[], now: number, limit: number, fits?: (entry: Entry) => boolean, depth?: number }} options
 * @returns {(Entry & { isWhole: boolean, isStrong: boolean, part: number })[]}   `isStrong`: the title has every word, without a typing error
 */
export function order(found, read, { text, words, now, limit, fits = () => true, depth = 400 }) {
  const phrase = words.join(' ');
  const parts = [...found.values()].map(({ part }) => part);
  const most = parts.reduce((best, part) => Math.max(best, part), 0);
  // When nothing has that much, the closest is still better than nothing.
  const least = most > 0.999 && words.length < 3 ? HALF : Math.min(LEAST_PART, most);
  const best = [...found].filter(([, { part }]) => part >= least).sort((a, b) => b[1].part * b[1].score - a[1].part * a[1].score).slice(0, depth);
  const list = [];
  for (const [id, { score, part }] of best) {
    const entry = read(id);
    if (!entry || !fits(entry)) continue;
    const title = wordsIn(entry.title);
    const isWhole = part > 0.999;
    const closest = words.map((word) => title.map((one) => compare(word, one, { isLast: word === words.at(-1) })).filter(Boolean)).filter(({ length }) => length);
    const inTitle = closest.length;
    const isNearly = (at) => words.every((word, index) => title[at + index] !== undefined && compare(word, title[at + index], { isLast: index === words.length - 1 }));
    const isPhrase = words.length > 1 && (` ${title.join(' ')}`.includes(` ${phrase}`) || title.some((_, at) => isNearly(at)));
    const value = score * part * freshness(entry.at, now) * (isPhrase ? 1.4 : 1) * (1 + 0.2 * (inTitle / Math.max(title.length, 1))) * (fold(entry.title) === fold(text) ? 2 : 1);
    list.push({ value: isWhole ? value + 1000 : value, entry: { ...entry, isWhole, part, isStrong: inTitle === words.length && closest.every((all) => all.some((one) => one !== 'near')) } });
  }
  list.sort((a, b) => b.value - a.value || b.entry.at - a.entry.at);
  const whole = list.filter(({ entry }) => entry.isWhole).length;
  // Something that has only half of the words says little beside good matches.
  return list.slice(0, whole >= 3 ? Math.min(limit, whole) : limit).map(({ entry }) => entry);
}
