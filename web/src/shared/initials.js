/**
 * The one rule for the initials of a source or a person, on every screen and on the server: the first letters of the
 * first and last word of the display name, or the first two letters of a single word. Punctuation and a leading "@"
 * do not count. The handle or address is used only when there is no display name.
 */
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const lettersOf = (word, count) => Array.from(graphemes.segment(word), ({ segment }) => segment).slice(0, count).join('');

function wordsOf(value) {
  const name = String(value || '').normalize('NFC').trim()
    // "Ada Example (@ada)" is Ada Example.
    .replace(/(?<=\S)\s*\(@[^()\s]*\)$/u, '')
    // Of a handle or an address alone, the part before the server: "@ada@social.example" and "ada@mail.example".
    .replace(/^@*([^\s@]+)@[^\s@]+$/u, '$1')
    // Of a web address, its own word: "ft.com" is FT.
    .replace(/^@*([a-z0-9-]+)(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/u, '$1');
  return name.split(/\s+/u).map((word) => word.replace(/[^\p{L}\p{N}\p{M}]+/gu, '')).filter(Boolean);
}

/** Empty when neither has a letter or a number. */
export function initialsOf(name, handle = '') {
  let words = wordsOf(name);
  if (!words.length) words = wordsOf(handle);
  if (!words.length) return '';
  // "The Harbour Gazette" is HG: a leading "The" gives way when two words follow it.
  if (words.length > 2 && /^the$/iu.test(words[0])) words = words.slice(1);
  const letters = words.length > 1 ? lettersOf(words[0], 1) + lettersOf(words.at(-1), 1) : lettersOf(words[0], 2);
  return lettersOf(letters.toLocaleUpperCase(), 2);
}
