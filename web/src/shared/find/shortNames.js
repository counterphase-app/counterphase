/**
 * Short names and what they stand for, so that “artificial intelligence” also finds what only says “AI”, and the other way
 * round. Only names that nearly always mean this. Everything is as `wordsIn` gives it.
 */
import { compare } from './words.js';

const NAMES = [
  ['ai', 'artificial intelligence'], ['ai', 'kunstliche intelligenz'], ['ai', 'kunstmatige intelligentie'], ['ai', 'intelligence artificielle'], ['ai', 'inteligencia artificial'], ['ai', 'intelligenza artificiale'],
  ['llm', 'large language model'], ['vr', 'virtual reality'], ['ar', 'augmented reality'], ['ev', 'electric vehicle'], ['ev', 'electric car'],
  ['eu', 'european union'], ['uk', 'united kingdom'], ['us', 'united states'], ['un', 'united nations'], ['ecb', 'european central bank'], ['nhs', 'national health service'],
].map((pair) => pair.map((name) => name.split(' ')));
/** Also words of their own, so they count as a name only when they are typed alone or in capitals. */
const ORDINARY = new Set(['us', 'un', 'ar', 'ai']);
/** “Tell us” is not about a country, so these are never looked for in place of the long name. */
const NEVER_FOR = new Set(['us', 'un', 'ar']);

/** Whether these words of the question are that name, also with a typing error in one of the longer ones. */
const isAt = (words, at, name) => name.every((one, index) => {
  const word = words[at + index];
  return word !== undefined && (word === one || (one.length > 3 && ['form', 'near'].includes(String(compare(word, one)))));
});

/**
 * The same question with the other name in it. @param {string[]} words @param {string} [text]   As it was typed
 * @returns {string[][]}
 */
export function otherNames(words, text = '') {
  const found = [];
  for (const [short, long] of NAMES) {
    for (const [from, to] of [[short, long], [long, short]]) {
      if (from === short && ORDINARY.has(short[0]) && words.length > 1 && !new RegExp(`\\b${short[0].toUpperCase()}\\b`).test(text)) continue;
      if (to === short && NEVER_FOR.has(short[0])) continue;
      const at = words.findIndex((_, index) => isAt(words, index, from));
      // One long name is enough. The others are for who types those.
      if (at >= 0 && !(from === short && found.length)) found.push([...words.slice(0, at), ...to, ...words.slice(at + from.length)]);
    }
  }
  return found;
}
