/**
 * The summary line of an item: one or two plain sentences written to the person about the whole item, what it says
 * and why it matters, never the headline again. Shown on cards, rows and in Context. Checked here: no links or addresses,
 * no number the item does not have, and something the title does not say.
 */
import { clip, cleanLine } from '../../text.mjs';
import { hasUnknownLongNumber, isEnglish, numbersAreKnown, unknownName } from './grounding.mjs';
import { matchesOutputLanguage } from './output-language.mjs';

export const MAX_OVERVIEW_CHARS = 220;

export const OVERVIEW_RULE = `overview: one or two plain sentences, at most ${MAX_OVERVIEW_CHARS} characters, stating the item's main facts directly as plain statements ("Jonah got the keys and will drop them back next week."), and why they may matter. Never open with a phrase about the reader ("You may want to note that…", "You may find it notable…", "You have a reply from…", "You get…"). Never repeat or rephrase the title, and never describe the item ("This article…", "The newsletter…"). Use only facts from the item; no links, addresses or numbers that are not in it. Leave it out when the item has too little text.`;

const MARKUP_RE = /:\/\/|\bwww\.|\]\(|\bmailto:|<\/?[a-z!]|\S@\S+\.\S|[<>{}]/i;
const DOMAIN_RE = /\b(?:[a-z0-9-]+\.)+[a-z]{2,63}\b/gi;
const LONG_NUMBER_RE = /\+?\d(?:[\s().-]?\d){6,}/;
const DESCRIBES_RE = /^(?:this|the) (?:article|newsletter|post|email|mail|message|item|story|episode|video|piece|text|thread)\b(?! (?:office|call|conference|you)\b)/i;
/** Filler about the reader before the fact. Stripped when the fact follows whole; otherwise the line is refused. */
const READER_LEAD_RE = /^(?:you (?:may|might) (?:want|wish|like) to (?:note|know|hear)|you (?:may|might|will) find it (?:notable|interesting|useful|worth noting|helpful)|it (?:may|might) (?:interest you|be worth noting|be useful to know)(?: to know)?|you should know|note) that\s+/i;
const READER_FILLER_RE = /^(?:you (?:get|got|have|'ve got|’ve got|receive|received|can read|will see|'ll see|’ll see|can see) (?:a |an |the )?(?:short |brief |quick |new |long |reflective )?(?:reply|note|message|mail|email|letter|update|round-?up|newsletter|summary|history|look|overview|digest|piece|report|opening|account|explainer|guide)\b|you'll see\b|you’ll see\b)/i;
const stripReaderLead = (line) => {
  const rest = line.replace(READER_LEAD_RE, '');
  return rest === line ? line : rest.charAt(0).toUpperCase() + rest.slice(1);
};
const PLAIN = new Set('this that these those with from about they them their there have your will would could should what when where which been were also only more most into than then just says said item'.split(' '));
const words = (text) => (text.toLowerCase().match(/\p{L}[\p{L}'’-]*/gu) || []).map((word) => word.replace(/['’]s$/, '').replace(/(?<=\p{L}{3})(?:es|s)$/u, ''));
const numbers = (text) => text.match(/\d+(?:[:.,]\d+)*/g) || [];
const fold = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const details = text => new Set([...words(text).filter(word => word.length > 1 && !PLAIN.has(word)), ...numbers(text)]);

export function addsSourceDetail(line, title, source) {
  if (!line || fold(line) === fold(title)) return 0;
  const headline = details(title);
  const text = source === undefined ? null : details(source);
  return [...details(line)].filter(word => !headline.has(word) && (!text || text.has(word))).length;
}

/** Details of `line` that `shown` does not already give: a longer summary must add facts, not repeat the card line. */
export function newDetails(line, shown) {
  const known = details(String(shown || ''));
  return [...details(String(line || ''))].filter(word => !known.has(word)).length;
}

/** Prefer a whole sentence. When a source gives only a short description or fragment, use its own words. */
export function sourceOverview(title, source) {
  const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const blocks = source.split(/\n+/u);
  for (const block of blocks) {
    for (const { segment } of sentences.segment(block.trim())) {
      const trimmed = segment.trim();
      const line = trimmed.length > MAX_OVERVIEW_CHARS ? trimmed.slice(0, MAX_OVERVIEW_CHARS - 1).replace(/\s+\S*$/u, '') + '…' : trimmed;
      if (line.length <= MAX_OVERVIEW_CHARS && !MARKUP_RE.test(line) && !LONG_NUMBER_RE.test(line)
        && !line.match(DOMAIN_RE) && addsSourceDetail(line, title)) return line;
    }
  }
  return '';
}

export function partialOverview(value, title, source) {
  const line = readSummaryText(value, `${title}\n${source}`, MAX_OVERVIEW_CHARS);
  return { line, details: addsSourceDetail(line, title, source) };
}

/**
 * @param {unknown} value   What the model answered
 * @param {string} title
 * @param {string} source   The item's own text (title included is fine)
 * @returns {string}   The line, or '' when it fails a check
 */
export function readOverview(value, title, source, maxLength = MAX_OVERVIEW_CHARS) {
  const known = String(source || '');
  const line = readSummaryText(value, `${title}\n${known}`, maxLength);
  if (!line) return '';
  // Something the title does not say: at least two words of the item's text that are not in the title.
  const inTitle = new Set(words(String(title || '')));
  const inText = new Set(words(known));
  const fresh = new Set(words(line).filter((word) => word.length >= 4 && !PLAIN.has(word) && !inTitle.has(word) && inText.has(word)));
  const meaningful = new Set(words(line).filter(word => word.length >= 4 && !PLAIN.has(word)));
  const overlap = [...meaningful].filter(word => inTitle.has(word)).length;
  const available = [...inText].filter(word => word.length >= 4 && !PLAIN.has(word) && !inTitle.has(word)).length;
  if (!fresh.size || fresh.size < Math.min(2, available) || overlap / meaningful.size >= 0.8) return '';
  if (title && fold(line).startsWith(fold(title))) return '';
  return line;
}

const SENTENCES = new Intl.Segmenter('en-GB', { granularity: 'sentence' });
/** A good answer a little over the limit keeps its whole sentences that fit, rather than being refused (Test 6: 226 of 220). */
function toLength(line, maxLength) {
  if (line.length <= maxLength) return line;
  let kept = '';
  for (const { segment } of SENTENCES.segment(line)) {
    if ((kept + segment).trimEnd().length > maxLength) break;
    kept += segment;
  }
  return kept.trim() || line;
}

export const canOverview = (text) => String(text || '').trim().length >= 80;

/**
 * Plain, grounded summary text. Takeaways can mention words from the headline.
 * @param {{ lenient?: boolean, allowSites?: boolean }} [options]   `lenient`: a faithful line is kept although it opens the
 *   wrong way or is one sentence too long. `allowSites`: a site that the source names, such as a shop, may be named
 */
export function readSummaryText(value, source, maxLength, { lenient = false, allowSites = false } = {}) {
  if (typeof value !== 'string' || !lenient && /[\r\n]/.test(value.trim())) return '';
  const whole = toLength(stripReaderLead(cleanLine(value, value.length)), maxLength);
  const line = lenient ? clip(whole, maxLength) : whole;
  if (line.length < 12 || line.length > maxLength || MARKUP_RE.test(line) || hasUnknownLongNumber(line, source)
    || !lenient && (DESCRIBES_RE.test(line) || READER_FILLER_RE.test(line)) || !matchesOutputLanguage(line)) return '';
  const sites = line.match(DOMAIN_RE) || [];
  if (sites.length && !(allowSites && sites.every(site => namesSite(source, site)))) return '';
  return numbersAreKnown(line, source) ? line : '';
}

/** The source names this site in its text, not only as part of an address. */
const namesSite = (source, site) => new RegExp(`(?<![\\w@./-])${site.replace(/[.\\-]/g, '\\$&')}(?![\\w/@-])`, 'i').test(source);

/** Below this a mail is short: there is nothing more to say about it than its one line. */
export const SHORT_MAIL_CHARS = 400;
const isShortMail = text => String(text || '').length < SHORT_MAIL_CHARS;
const key = word => word.slice(0, 5);
const meaningful = text => words(text).filter(word => word.length >= 4 && !PLAIN.has(word));

/**
 * A line about a mail. Every number, date and name must be in the mail. Words need not be: a paraphrase of a short note
 * and a summary of a mail in another language share few with it.
 * @returns {{ line: string, why?: 'rejected' | 'nothing' | 'empty' }}   `nothing`: a short mail with no more to say
 */
export function readMailLine(value, title, text, maxLength, { lenient = false, mayRepeatTitle = false } = {}) {
  const spare = isShortMail(text) ? 'nothing' : 'empty';
  if (value === undefined || value === null || typeof value === 'string' && !value.trim()) return { line: '', why: spare };
  const source = `${title}\n${text}`;
  const line = readSummaryText(value, source, maxLength, { lenient, allowSites: true });
  if (!line || unknownName(line, source)) return { line: '', why: 'rejected' };
  const own = [...new Set(meaningful(line))];
  const known = new Set(meaningful(source).map(key));
  const inText = new Set(meaningful(text)).size;
  const shared = own.filter(word => known.has(key(word))).length;
  if (isEnglish(source) && shared < (inText >= 12 ? 2 : inText >= 4 ? 1 : 0)) return { line: '', why: 'rejected' };
  if (!mayRepeatTitle) {
    const headline = new Set(words(title));
    const repeated = own.filter(word => headline.has(word)).length;
    if (!addsSourceDetail(line, title) || own.length && repeated / own.length >= 0.8 && !addsSourceDetail(line, title, text)) return { line: '', why: spare };
  }
  return { line };
}
