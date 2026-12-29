/**
 * Which public items report the same event, so that one event takes one place on the front page.
 *
 * Pure functions, without word lists, so every language counts the same. A wrong match hides a story and a missed
 * one only costs a place, so in doubt there is no match. What an AI said about two items wins over the words. It
 * reads hostile text, though, so it can join only items whose own words give some support.
 */

const HOUR_MS = 3_600_000;
export const EVENT_WINDOW_MS = 72 * HOUR_MS;
/** One source can report an event twice. With more time in between it is more often a series. */
const SAME_SOURCE_MS = 18 * HOUR_MS;
const MAX_EXCERPT_CHARS = 400;
/** Endings differ. The first letters are enough to recognise a word. */
const STEM_CHARS = 6;
const MIN_WORD_CHARS = 4;

/** How much of each title must be in the other item, by weight, and how much together. */
const MIN_FOUND = 0.55;
const MIN_FOUND_TOGETHER = 1.3;
/** When one title names something that the other item does not have, such as another opponent. */
const MIN_FOUND_WITH_OWN_NAME = 1.45;
/** How much of the shorter text must be in the other. The next step of a story has new text with the old names. */
const MIN_TEXT = 0.5;
const MIN_SHARED = 4;
const MIN_SHARED_IN_TITLES = 2;
/** Names and numbers that both items have. "Strong wind" alone is not an event. */
const MIN_SHARED_NAMES = 2;

const NUMBER_RE = /^\p{N}/u;
const ASCII_RE = /^[\x00-\x7f]*$/;
/** Short words are glue, apart from names such as EU. */
const ABBREVIATION_RE = /^\p{Lu}{2,}$/u;
const TOKEN_RE = /\p{N}+(?:[.,:–-]\p{N}+)*|[\p{L}\p{M}]+/gu;
/** Written without spaces, so each two characters count as a word. */
const UNSPACED_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * @typedef {{ id: string, kind: string, source: string, title: string, excerpt: string, publishedAt: number }} Report
 *   A public item. `source` is the feed or account it came from
 * @typedef {{ report: Report, title: Set<string>, all: Set<string>, names: Set<string>, lower: Set<string>, numbers: Set<string> }} Doc
 * @typedef {{ docs: Map<string, Doc>, pairs: Map<string, string[]>, hasSupport: (a: string, b: string) => boolean }} Matches
 *   `pairs` holds for each item the ones that report the same event, judged by words. `hasSupport` is the weaker question
 *   whether their words allow an AI to join them
 * @typedef {{ ids: string[], events: string[][] }} Judgement   What an AI said: of these items, which report one event
 */

/** @returns {Doc} */
function readWords(report) {
  const doc = { report, title: new Set(), all: new Set(), names: new Set(), lower: new Set(), numbers: new Set() };
  for (const isTitle of [true, false]) {
    const add = (word) => {
      if (isTitle) doc.title.add(word);
      doc.all.add(word);
      return word;
    };
    for (const token of (isTitle ? report.title : report.excerpt.slice(0, MAX_EXCERPT_CHARS)).match(TOKEN_RE) || []) {
      // 3-1 and 3:1, and 1,200 and 1.200.
      if (NUMBER_RE.test(token)) doc.numbers.add(add(token.replace(/[,:–-]/g, '.')));
      else if (UNSPACED_RE.test(token)) {
        const letters = [...token];
        for (let i = 0; i < Math.max(1, letters.length - 1); i += 1) add(letters.slice(i, i + 2).join(''));
      } else if (token.length >= MIN_WORD_CHARS || ABBREVIATION_RE.test(token)) {
        const plain = ASCII_RE.test(token) ? token : token.normalize('NFKD').replace(/\p{M}/gu, '');
        const lower = plain.toLowerCase();
        (lower === plain ? doc.lower : doc.names).add(add(lower.slice(0, STEM_CHARS)));
      }
    }
  }
  return doc;
}

/** @param {Doc[]} docs */
function weigh(docs) {
  const counts = new Map();
  const lower = new Map();
  for (const doc of docs) {
    for (const word of doc.all) counts.set(word, (counts.get(word) || 0) + 1);
    for (const word of doc.lower) lower.set(word, (lower.get(word) || 0) + 1);
  }
  const common = Math.max(8, docs.length * 0.05);
  const weights = new Map([...counts].map(([word, count]) => [word, Math.log(1 + (docs.length + 20) / (count + 1))]));
  return {
    weight: (word) => weights.get(word),
    isUncommon: (word) => counts.get(word) <= common,
    /** A number, or a word with a capital that hardly anyone writes without. In German that is every noun, which only makes it stricter. */
    isName: (word, doc) => doc.numbers.has(word) || (doc.names.has(word) && (lower.get(word) || 0) * 10 <= counts.get(word)),
  };
}

/**
 * @param {Doc} a
 * @param {Doc} b
 */
function isSameEvent(a, b, words) {
  if (a.report.source === b.report.source) {
    // Episodes share their names and their description.
    if (a.report.kind === 'podcast' && b.report.kind === 'podcast') return false;
    if (Math.abs(a.report.publishedAt - b.report.publishedAt) > SAME_SOURCE_MS) return false;
  }
  let inTitles = 0;
  for (const word of a.title) if (b.title.has(word)) inTitles += 1;
  if (inTitles < MIN_SHARED_IN_TITLES) return false;
  const aInB = partOf(a.title, b.all, words.weight);
  const bInA = partOf(b.title, a.all, words.weight);
  if (Math.min(aInB, bInA) < MIN_FOUND || aInB + bInA < MIN_FOUND_TOGETHER) return false;
  if (Math.max(partOf(a.all, b.all, words.weight), partOf(b.all, a.all, words.weight)) < MIN_TEXT) return false;
  if (sharedNames(a, b, words).length < MIN_SHARED_NAMES || [...a.all].filter((word) => b.all.has(word)).length < MIN_SHARED) return false;
  const hasOwnName = (from, to) => [...from.title].some((word) => !to.all.has(word) && words.isName(word, from));
  const [aHas, bHas] = [hasOwnName(a, b), hasOwnName(b, a)];
  // Two matches, two earthquakes, two days: each title names something that the other item does not have.
  if (aHas && bHas) return false;
  return !(aHas || bHas) || aInB + bInA >= MIN_FOUND_WITH_OWN_NAME;
}

/** How much of `words` is in `all`, from 0 to 1. */
function partOf(words, all, weight) {
  let found = 0;
  let total = 0;
  for (const word of words) {
    total += weight(word);
    if (all.has(word)) found += weight(word);
  }
  return total ? found / total : 0;
}

const sharedNames = (a, b, words) =>
  [...a.all].filter((word) => b.all.has(word) && words.isUncommon(word) && (words.isName(word, a) || words.isName(word, b)));

/** A confirmed pair must share names or numbers in the publisher bodies themselves. */
export function hasEventBodySupport(a, b) {
  const docs = [a, b].map((excerpt) => readWords({ title: '', excerpt }));
  return sharedNames(...docs, weigh(docs)).length >= MIN_SHARED_NAMES;
}

/**
 * Compare reports by their words.
 * @param {Report[]} reports
 * @param {Matches} [previous]   The last result. What did not change is used again
 * @returns {Matches}
 */
export function matchReports(reports, previous) {
  let isSame = previous?.docs.size === reports.length;
  const docs = new Map();
  for (const report of reports) {
    const known = previous?.docs.get(report.id);
    const isKnown = known && ['title', 'excerpt', 'source', 'kind', 'publishedAt'].every((key) => known.report[key] === report[key]);
    isSame &&= isKnown;
    docs.set(report.id, isKnown ? known : readWords(report));
  }
  if (isSame) return previous;

  const list = [...docs.values()];
  const words = weigh(list);
  const pairs = new Map();
  const byWord = new Map();
  for (const doc of list) {
    // Only items that share an uncommon word of their titles are worth a comparison.
    const near = new Set();
    for (const word of doc.title) {
      if (!words.isUncommon(word)) continue;
      const others = byWord.get(word) || [];
      for (const other of others) near.add(other);
      others.push(doc);
      byWord.set(word, others);
    }
    for (const other of near) {
      if (!isSameEvent(doc, other, words)) continue;
      for (const [from, to] of [[doc, other], [other, doc]]) pairs.set(from.report.id, [...(pairs.get(from.report.id) || []), to.report.id]);
    }
  }
  return {
    docs, pairs,
    hasSupport(a, b) {
      const [one, two] = [docs.get(a), docs.get(b)];
      if (!one || !two) return false;
      const names = sharedNames(one, two, words);
      if (names.length >= MIN_SHARED_NAMES && names.some((name) => one.title.has(name)) && names.some((name) => two.title.has(name))) return true;
      // The names of a very big story are in so many items that they are not unusual any more.
      const inTitles = [...one.title].filter((word) => two.title.has(word));
      return inTitles.length > MIN_SHARED_IN_TITLES && inTitles.some((word) => words.isName(word, one) || words.isName(word, two));
    },
  };
}

/**
 * Keep of an AI's answer what the words support. In a group every two items must support each other, so an article
 * full of borrowed names cannot tie unrelated stories together.
 *
 * @param {Judgement} judgement
 * @param {Matches} matches
 * @returns {Judgement}   Without the items that did not fit, about which nothing is known then
 */
export function checkJudgement({ ids, events }, matches) {
  const refused = new Set();
  const kept = events.map((event) => event.reduce((group, id) => {
    if (group.every((other) => matches.hasSupport(id, other))) return [...group, id];
    refused.add(id);
    return group;
  }, []));
  return { ids: ids.filter((id) => !refused.has(id)), events: kept.filter((group) => group.length > 1) };
}

/**
 * Every member matches its lead itself, so A = B and B = C never makes A = C.
 *
 * @param {Matches} matches
 * @param {{ order: string[], fixed?: Set<string>, judgements?: Judgement[], isFree?: (lead: string, id: string) => boolean }} options
 *   `order` holds every id, the best lead first. `fixed` ids never become a member. The last judgement about two
 *   items counts. `isFree` keeps an item out of one group
 * @returns {Map<string, string[]>}   Lead -> members, only where there are members
 */
export function groupReports(matches, { order, fixed = new Set(), judgements = [], isFree = () => false }) {
  const about = new Map();
  for (const judgement of judgements) for (const id of judgement.ids) about.set(id, [...(about.get(id) || []), judgement]);
  const groups = new Map();
  const taken = new Set();
  const place = new Map(order.map((id, index) => [id, index]));
  for (const lead of order) {
    if (taken.has(lead)) continue;
    taken.add(lead);
    const same = new Set(matches.pairs.get(lead));
    for (const { ids, events } of about.get(lead) || []) {
      for (const id of ids) same.delete(id);
      for (const id of events.find((event) => event.includes(lead)) || []) same.add(id);
    }
    const members = [...same].filter((id) => place.has(id) && !taken.has(id) && !fixed.has(id) && !isFree(lead, id)).sort((a, b) => place.get(a) - place.get(b));
    for (const id of members) taken.add(id);
    if (members.length) groups.set(lead, members);
  }
  return groups;
}
