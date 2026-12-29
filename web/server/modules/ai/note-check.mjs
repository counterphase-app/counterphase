/**
 * What of a detailed note may be shown. It is checked against its source sentence by sentence:
 * - words between quotation marks stand in the source word for word, and so does the name of who said them;
 * - every number is in the source, in this form or an equal one, and a long number digit for digit;
 * - every name inside a sentence is in the source;
 * - no addresses, pictures or HTML.
 * A sentence that fails is left out, and the reader hears how many were. When too much fails, the whole note is refused.
 * Pure and local.
 */
import { cleanParagraphs } from '../../text.mjs';
import { hasUnknownLongNumber, numbersAreKnown, unknownName } from './grounding.mjs';
import { matchesOutputLanguage } from './output-language.mjs';

const MIN_WORDS = 40;
const MAX_WORDS = 1150;
const MAX_FAILED_SHARE = 0.25;
const MARKUP_RE = /:\/\/|\bwww\.|\bmailto:|\]\(|!\[|\[\[|<\/?[a-z!]|\S@\S+\.\S/i;
const SENTENCES = new Intl.Segmenter('en-GB', { granularity: 'sentence' });
const QUOTED_RE = /[“"]([^“”"]+)[”"]/g;

const withoutMarks = (text) => text.replace(/[*_`]+/g, '');
/** The same words, whatever kind of quotation mark, dash or space stands between them. */
const plain = (text) => ` ${withoutMarks(text).normalize('NFKC').toLowerCase().replace(/[‘’‚‛]/g, "'").replace(/[“”„«»"]/g, '').replace(/[‐-―−]/g, '-').replace(/\s*-\s+|\s+-\s*/g, ' - ').replace(/\s+/g, ' ').trim()} `;
const wordsIn = (text) => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu) || []).length;

export function createNoteCheck(source, { isMail = false } = {}) {
  const whole = plain(source);
  const isVerbatim = (words) => {
    const wanted = plain(words).trim().replace(/[.,;:!?]+$/, '').trim();
    if (!wanted) return false;
    // Whole words: “art” is not a quotation from “party”.
    for (let at = whole.indexOf(wanted); at >= 0; at = whole.indexOf(wanted, at + 1)) {
      if (!/[\p{L}\p{N}]/u.test(whole[at - 1] || '') && !/[\p{L}\p{N}]/u.test(whole[at + wanted.length] || '')) return true;
    }
    return false;
  };
  const isKnown = (sentence) => {
    const text = withoutMarks(sentence).trim();
    if (MARKUP_RE.test(text) || hasUnknownLongNumber(text, source) || !numbersAreKnown(text, source)) return false;
    if ([...text.matchAll(QUOTED_RE)].some(([, words]) => !isVerbatim(words))) return false;
    // The first word has a capital in any case. In a mail a name there counts too, as in its short summary.
    const inside = text.replace(/^(\P{L}*)(\p{Lu})/u, (_all, before, letter) => before + letter.toLowerCase());
    return !unknownName(isMail ? text : inside, source);
  };
  /** “Words” — Speaker */
  const isQuotation = (line) => {
    const text = withoutMarks(line).trim();
    const [, words, rest] = /^[“"](.+)[”"]\s*(.*)$/u.exec(text) || [];
    if (!words || MARKUP_RE.test(text) || !isVerbatim(words)) return false;
    const speaker = rest.replace(/^[\s—–,-]+/u, '').trim();
    return !speaker || isKnown(speaker) && (speaker.match(/\p{Lu}[\p{L}'’-]*/gu) || []).every((name) => isVerbatim(name.replace(/['’]s$/, '')));
  };
  return { isVerbatim, isKnown, isQuotation };
}

/**
 * @param {string} answer   What the model wrote @param {string} source   Title and text
 * @returns {{ body: string, leftOut: number } | { why: 'rejected' | 'empty' }}
 */
export function readNote(answer, source, { title = '', isMail = false } = {}) {
  const text = cleanParagraphs(String(answer || '')).replace(/^```\w*\n([\s\S]*?)\n```$/, '$1').trim();
  if (wordsIn(text) < MIN_WORDS) return { why: 'empty' };
  const check = createNoteCheck(source, { isMail });
  let total = 0;
  let leftOut = 0;
  const lines = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) {
      lines.push('');
      continue;
    }
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const words = withoutMarks(heading[1]).trim();
      // The title is above the note already.
      if (!lines.some(Boolean) && title && plain(words) === plain(title)) continue;
      lines.push(MARKUP_RE.test(words) || !numbersAreKnown(words, source) ? '## More' : `## ${words}`);
      continue;
    }
    const quote = /^>\s*(.*)$/.exec(line);
    if (quote) {
      if (!quote[1]) continue;
      total += 1;
      if (check.isQuotation(quote[1])) lines.push(`> ${withoutMarks(quote[1])}`);
      else leftOut += 1;
      continue;
    }
    const [, mark, rest] = /^((?:[-*•]|\d{1,3}[.)])\s+)?(.*)$/.exec(line) || [];
    const kept = [];
    for (const { segment } of SENTENCES.segment(rest)) {
      if (!segment.trim()) continue;
      total += 1;
      if (check.isKnown(segment)) kept.push(segment);
      else leftOut += 1;
    }
    if (!kept.length) continue;
    let words = kept.join('').trim();
    // A pair of marks that lost its other half.
    if ((words.match(/\*\*/g) || []).length % 2) words = words.replace(/\*\*/g, '');
    lines.push(`${mark ? (/^\d/.test(mark) ? mark : '- ') : ''}${words}`);
  }
  if (!total || leftOut / total > MAX_FAILED_SHARE) return { why: 'rejected' };
  const sections = [];
  for (const line of lines) {
    if (line.startsWith('## ')) sections.push([line]);
    else if (sections.length) sections.at(-1).push(line);
    else if (line) sections.push([line]);
  }
  const kept = [];
  let size = 0;
  for (const section of sections) {
    if (section[0].startsWith('## ') && !section.slice(1).some(Boolean)) continue;
    const words = wordsIn(section.join(' '));
    // An answer without end stops after a whole section.
    if (kept.length && size + words > MAX_WORDS) break;
    size += words;
    kept.push(section.join('\n').trim());
  }
  const body = kept.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  if (size < MIN_WORDS) return { why: 'rejected' };
  if (!/^## In short$/im.test(body) || !matchesOutputLanguage(withoutMarks(body.replace(/^>.*$/gm, '')))) return { why: 'rejected' };
  return { body, leftOut };
}
