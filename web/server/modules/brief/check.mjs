/** The strict check of what an AI wrote from items of the day. Names, numbers and links must stand in what it was given. */
import { cleanLine } from '../../text.mjs';
import { matchesOutputLanguage } from '../ai/output-language.mjs';
import { MAX_GREETING_CHARS } from './greeting.mjs';

export const MAX_SENTENCES = 3;
const MAX_SENTENCE_CHARS = 240;
const LINK_RE = /:\/\/|\bwww\.|\]\(|\bmailto:|<\/?[a-z!]|@|[*_`#]|\b[a-z0-9-]+\.(?:com|org|net|io|co|dev|app|ai|info|biz|xyz|uk|de|fr|es|it|nl|eu|ch|at|ru|cn)\b/i;
const NUMBER_RE = /\d+(?:[.,:]\d+)*/g;
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** Words that can open a sentence with a capital letter without being a name. */
export const OPENERS = new Set(`a about after all also an and another any as at before both but by during each early every first for from get have here how if in it its just last late later leave
  less long look make meet more most much new next no nobody not nothing now on once one only or other over read several since so some soon start still take that the then there these they this
  those though three to today tomorrow tonight two under until what when where which while who why with within worth you your yours
  separately meanwhile elsewhere additionally finally however similarly likewise together overall plus besides instead otherwise yet although
  despite because unless whether even neither either many few such its their his her he she we our alongside among amid across against
  around between beyond following including unlike according further furthermore moreover notably critics experts officials analysts
  researchers there's it's`.split(/\s+/));
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const wordsOf = (text) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));

/**
 * @param {string} text   One or more sentences
 * @param {string[]} sources   The text of the items that it says it is based on
 * @param {string} now   Day and part of the day, as the AI was told
 */
export function isFaithful(text, sources, now) {
  const given = `${sources.join('\n')}\n${now}`;
  const words = wordsOf(given);
  const numbers = new Set(given.match(NUMBER_RE) || []);
  const isNumber = (one) => numbers.has(one) || (Number(one) === sources.length && sources.length > 1);
  if (LINK_RE.test(text) || !(text.match(NUMBER_RE) || []).every(isNumber)) return false;
  return text.split(/(?<=[.!?…:])\s+/).every((sentence) => [...sentence.matchAll(/[\p{L}\p{N}]+/gu)].every(([word], index) => {
    const low = word.toLowerCase();
    const count = NUMBER_WORDS.indexOf(low);
    if (count > 1) return words.has(low) || count === sources.length;
    if (!/^\p{Lu}/u.test(word) || word === 'I') return true;
    return words.has(low) || (index === 0 && OPENERS.has(low));
  }));
}

/**
 * @param {string} answer
 * @param {{ id: string, text: string }[]} facts   In the order of their numbers
 * @param {{ now: string, lines: string[] }} day   `lines` are the examples for the greeting
 * @returns {{ sentences: { text: string, ids: string[] }[], greeting: string | null, isSerious: boolean }}   What passed the check
 */
export function readBriefAnswer(answer, facts, { now, lines }) {
  const nothing = { sentences: [], greeting: null, isSerious: false };
  let parsed;
  try {
    parsed = JSON.parse(answer.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/, '$1'));
  } catch {
    return nothing;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.glance) || parsed.glance.length > MAX_SENTENCES) return nothing;
  const sentences = parsed.glance.map((entry) => readSentence(entry, facts, now));
  // A part of the answer that is wrong says something about the rest.
  if (sentences.includes(null)) return nothing;
  const isSerious = parsed.mood === 'serious';
  return { sentences, greeting: isSerious ? null : readGreeting(parsed.greeting, facts, lines), isSerious };
}

function readSentence(entry, facts, now) {
  if (!isRecord(entry) || typeof entry.text !== 'string' || entry.text.length > MAX_SENTENCE_CHARS || !Array.isArray(entry.items) || !entry.items.length) return null;
  const used = [...new Set(entry.items)].map((n) => (Number.isInteger(n) ? facts[n - 1] : undefined));
  if (used.includes(undefined)) return null;
  const text = cleanLine(entry.text, MAX_SENTENCE_CHARS);
  return matchesOutputLanguage(text) && isFaithful(text, used.map((fact) => fact.text), now) ? { text: /[.!?…]$/.test(text) ? text : `${text}.`, ids: used.map(({ id }) => id) } : null;
}

/** Nobody knows who keeps what, so an AI greets no holiday or festival. The page does, for the days a person ticked. */
const FESTIVAL = /\b(christmas|xmas|yuletide|easter|good friday|lent|eid|ramadan|mubarak|diwali|deepavali|hanukkah|chanukah|rosh hashanah|shanah|passover|holi)\b/i;

/** A greeting has nothing of the items in it: no name, no number, and no longer word that only they have. */
function readGreeting(value, facts, lines) {
  if (typeof value !== 'string') return null;
  const text = cleanLine(value, 200);
  if (FESTIVAL.test(text)) return null;
  if (lines.includes(text)) return text;
  // The page says these itself. From an AI they come with a name that it made up.
  if (/^(good (morning|afternoon|evening|night|day)|hello|hi|welcome)\b/i.test(text)) return null;
  const bare = text.replaceAll('{name}', '');
  if (!matchesOutputLanguage(bare) || text.length > MAX_GREETING_CHARS || LINK_RE.test(bare) || /[\d{}\p{Extended_Pictographic}]/u.test(bare) || (text.match(/!/g) || []).length > 1) return null;
  const known = wordsOf(`${lines.join(' ')} morning afternoon evening night`);
  const ofItems = wordsOf(facts.map((fact) => fact.text).join(' '));
  const isClean = [...bare.matchAll(/[\p{L}\p{N}]+/gu)].every(([word], index) => {
    const low = word.toLowerCase();
    return known.has(low) || ((index === 0 ? OPENERS.has(low) : !/^\p{Lu}/u.test(word)) && !(low.length > 3 && ofItems.has(low)));
  });
  return isClean ? text : null;
}
