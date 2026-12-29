/** Words as a search compares them: without capitals and accents, in other forms, and with a typing error. No word lists for one language. */

const WORD_RE = /[\p{L}\p{N}\p{M}]+/gu;
/** Written without spaces, so a word is somewhere inside a longer run. */
export const UNSPACED_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

export const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** @returns {string[]} */
export const wordsIn = (text) => fold(String(text ?? '').toWellFormed()).match(WORD_RE) || [];

/** What can stand at the end of two forms of one word: bridges, swaying, studied, Häuser, gewerkte. */
const ENDINGS = new Set(`|s|es|e|en|n|er|ers|ern|r|ed|d|t|te|ten|ing|ings|ly|y|ies|ied|ier|iest|est|al|ally|in|innen|je|jes|tje|tjes|se|sen|aux|x`.split('|'));
const VERBS = ['ing', 'ed', 'er', 'ers', 'en', 'e'];
const MIN_STEM = 3;

/** Two forms of one word. The part that they share has to be most of it. */
export function isForm(a, b) {
  if (a === b) return true;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  if (at < MIN_STEM) return false;
  const [restA, restB] = [a.slice(at), b.slice(at)];
  // Running and run, stopped and stop, baking and bake.
  const isDoubled = (rest, other) => (other === '' && rest[0] === a[at - 1] && VERBS.includes(rest.slice(1))) || (other === 'e' && rest === 'ing');
  if (isDoubled(restA, restB) || isDoubled(restB, restA)) return true;
  return at * 2 >= Math.max(a.length, b.length) && ENDINGS.has(restA) && ENDINGS.has(restB) && isStem(a, b, at);
}
/** Short words that share three letters are mostly other words: "cart" and "cars". One must then be the start of the other. */
const isStem = (a, b, at) => at >= 5 || at === Math.min(a.length, b.length) || (at >= 4 && Math.min(a.length, b.length) >= 5) || (at === Math.min(a.length, b.length) - 1 && /y$/.test(a.length < b.length ? a : b));

/** How many typing errors a word of this length may have. */
const allowed = (length) => (length < 4 ? 0 : length < 8 ? 1 : 2);

/** A letter too many, too few, different, or two that changed places. */
export function isNear(a, b) {
  const most = allowed(Math.min(a.length, b.length));
  if (!most || Math.abs(a.length - b.length) > most || /\p{N}/u.test(a) || /\p{N}/u.test(b)) return false;
  // Hardly anybody gets the first letter wrong, and "light" is not "night".
  if (a[0] !== b[0] && !(a[0] === b[1] && a[1] === b[0])) return false;
  let before = [];
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    let least = i;
    for (let j = 1; j <= b.length; j += 1) {
      let cost = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cost = Math.min(cost, before[j - 2] + 1);
      next.push(cost);
      least = Math.min(least, cost);
    }
    if (least > most) return false;
    before = row;
    row = next;
  }
  return row[b.length] <= most;
}

/** How good a word in a text is for the word that was typed. Typing errors count only where nothing better is. */
export const QUALITY = Object.freeze({ exact: 1, form: 0.9, start: 0.7, near: 0.5 });

/** The words of an index, so that other forms of a word are found without looking at every text. */
export function openVocabulary(words) {
  const byStart = new Map();
  const byLength = new Map();
  const unspaced = [];
  const put = (map, key, word) => (map.has(key) ? map.get(key).push(word) : map.set(key, [word]));
  for (const word of words) {
    put(byStart, word.slice(0, MIN_STEM), word);
    put(byLength, word.length, word);
    if (UNSPACED_RE.test(word)) unspaced.push(word);
  }
  return {
    forms: (word) => (UNSPACED_RE.test(word) ? unspaced.filter((other) => other !== word && other.includes(word)) : (byStart.get(word.slice(0, MIN_STEM)) || []).filter((other) => other !== word && isForm(word, other))),
    startsWith: (word) => (word.length < MIN_STEM ? words : byStart.get(word.slice(0, MIN_STEM)) || []).filter((other) => other !== word && other.startsWith(word)),
    near: (word) => [-2, -1, 0, 1, 2].flatMap((more) => byLength.get(word.length + more) || []).filter((other) => isNear(word, other)),
  };
}

/** @returns {keyof typeof QUALITY | null} */
export function compare(typed, word, { isLast = false } = {}) {
  if (typed === word) return 'exact';
  if (isForm(typed, word)) return 'form';
  if ((isLast || typed.length >= 4) && word.startsWith(typed)) return 'start';
  return isNear(typed, word) ? 'near' : null;
}
