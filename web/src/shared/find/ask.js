/**
 * What a person types, read as they mean it: “that video about the joiner I half watched last month” is a kind, a time,
 * something they did, and one word to look for. Each filter is shown, and can be taken away when it was not meant.
 */
import { wordsIn } from './words.js';

const DAY_MS = 86_400_000;
const MAX_CHARS = 300;
const MAX_WORDS = 12;

/** Words that say nothing about what is looked for. Only left out while other words remain. */
const GLUE = new Set(`a about after all also am an and any are as at be because been before but by can could did do does done for from get give got had has have he her him his how i if in into is it its just
  like look looking find search show me me my maybe myself no not of on one or our out she should so some somebody someone something somewhere than that the their them then there these they thing things this those to too
  us was we were what when where which while who whom whose why will with would you your where s t d ll re ve m old other once again remember think recall know anything everything piece bit kind sort called
  der die das und oder ein eine einer mit von zu im in den dem des ist war ich mir wo wie was
  de het een en of van met in op te er is was ik mij waar hoe wat die dat`.split(/\s+/));

/** What a person calls each kind. `isPlain`: it is as often a subject, so it counts only where a kind is said. */
const KINDS = [
  { id: 'mail', label: 'Mail', words: ['mail', 'mails', 'email', 'emails', 'e-mail', 'e-mails', 'message', 'messages', 'letter'] },
  { id: 'video', label: 'Videos', words: ['video', 'videos', 'clip', 'youtube'] },
  { id: 'podcast', label: 'Podcasts', words: ['podcast', 'podcasts', 'episode', 'episodes'] },
  { id: 'reading', label: 'Articles', words: ['article', 'articles', 'essay', 'newsletter', 'story'] },
  { id: 'social', label: 'Posts', words: ['post', 'posts', 'toot', 'tweet'] },
  { id: 'event', label: 'Calendar', words: ['event', 'events', 'appointment', 'appointments', 'meeting', 'meetings'] },
  { id: 'reminder', label: 'Reminders', words: ['reminder', 'reminders', 'todo', 'to-do', 'task', 'tasks'] },
  { id: 'note', label: 'Notes', words: ['note', 'notes'] },
  { id: 'highlight', label: 'Highlights', words: ['highlight', 'highlights', 'quote', 'passage'] },
];
const KIND_WORDS = KINDS.flatMap(({ words }) => words).join('|');
export const KIND_LABELS = Object.freeze(Object.fromEntries(KINDS.map(({ id, label }) => [id, label])));

const USES = [
  { id: 'unfinished', label: 'Not finished', re: /\b(?:(?:i )?(?:only )?(?:half|partly)[ -](?:watched|listened(?: to)?|heard|read|finished|seen)|(?:i )?(?:did not|didn['’]t|never|haven['’]t|have not) finish(?:ed)?)\b/i },
  { id: 'saved', label: 'Saved', re: /\b(?:(?:that |which )?i(?: have|['’]ve)? saved|saved (?=(?:article|video|podcast|episode|post|mail|item|thing)s?\b)|in (?:my )?saved)\b/i },
  { id: 'answered', label: 'Answered', re: /\b(?:that |which )?i(?: have|['’]ve)? (?:answered|replied to)\b/i },
  { id: 'played', label: 'Played', re: /\b(?:that |which )?i(?: have|['’]ve)? (?:watched|listened to|played|heard)\b/i },
  { id: 'opened', label: 'Opened', re: /\b(?:that |which )?i(?: have|['’]ve)? (?:already )?(?:opened|read|seen|saw)\b/i },
];
export const USE_LABELS = Object.freeze(Object.fromEntries(USES.map(({ id, label }) => [id, label])));

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const COUNTS = { a: 1, an: 1, one: 1, two: 2, 'a couple of': 2, three: 3, 'a few': 4, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const named = (names) => names.map((name) => `${name}|${name.slice(0, 3)}`).join('|');

const midnight = (at, days = 0) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
};
const month = (at, count = 0) => new Date(new Date(at).getFullYear(), new Date(at).getMonth() + count, 1).getTime();
const year = (value) => new Date(value, 0, 1).getTime();
/** Weeks begin on Monday. */
const week = (at, count = 0) => midnight(at, -((new Date(at).getDay() + 6) % 7) + count * 7);

/** Each gives the moments that it means: from the first, until the second. A person is seldom exact, so “ago” is wide. */
const TIMES = [
  [/\b(?:the day before yesterday)\b/i, (at) => [midnight(at, -2), midnight(at, -1)]],
  [/\byesterday\b/i, (at) => [midnight(at, -1), midnight(at)]],
  [/\b(?:today|this morning|this afternoon|this evening|tonight)\b/i, (at) => [midnight(at), midnight(at, 1)]],
  [/\btomorrow\b/i, (at) => [midnight(at, 1), midnight(at, 2)]],
  [/\bthis week\b/i, (at) => [week(at), week(at, 1)]],
  [/\b(?:last|past) week\b/i, (at) => [week(at, -1), midnight(at, 1)]],
  [/\bnext week\b/i, (at) => [week(at, 1), week(at, 2)]],
  [/\bthis month\b/i, (at) => [month(at), month(at, 1)]],
  [/\b(?:last|past) month\b/i, (at) => [month(at, -1), Math.min(month(at), at)]],
  [/\bnext month\b/i, (at) => [month(at, 1), month(at, 2)]],
  [/\bthis year\b/i, (at) => [year(new Date(at).getFullYear()), year(new Date(at).getFullYear() + 1)]],
  [/\blast year\b/i, (at) => [year(new Date(at).getFullYear() - 1), year(new Date(at).getFullYear())]],
  [/\b(?:recently|lately|the other day)\b/i, (at) => [midnight(at, -14), midnight(at, 1)]],
  [/\b(?:(a couple of|a few|an?|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,3})) (day|week|month|year)s? ago\b/i, (at, [, count, unit]) => {
    const size = { day: 1, week: 7, month: 30, year: 365 }[unit.toLowerCase()];
    const days = (COUNTS[count.toLowerCase()] || Number(count) || 1) * size;
    const loose = Math.max(1, Math.round(Math.max(size * 0.7, days * 0.35)));
    return [midnight(at, -days - loose), midnight(at, Math.min(1, -days + loose))];
  }],
  [new RegExp(`\\b(?:(?:last|on|this) )(${named(DAYS)})\\b`, 'i'), (at, [, day]) => {
    const back = (new Date(at).getDay() - DAYS.findIndex((name) => name.startsWith(day.toLowerCase().slice(0, 3))) + 7) % 7 || 7;
    return [midnight(at, -back), midnight(at, 1 - back)];
  }],
  [new RegExp(`\\b(?:in|from|since|last|of) (${named(MONTHS)})(?: (\\d{4}))?\\b`, 'i'), (at, [, name, chosen]) => {
    const index = MONTHS.findIndex((one) => one.startsWith(name.toLowerCase().slice(0, 3)));
    const now = new Date(at);
    const of = Number(chosen) || now.getFullYear() - Number(index > now.getMonth());
    return [new Date(of, index, 1).getTime(), new Date(of, index + 1, 1).getTime()];
  }],
  [/\b(?:in|from) ((?:19|20)\d{2})\b/i, (_at, [, value]) => [year(Number(value)), year(Number(value) + 1)]],
];

/**
 * @typedef {'kind' | 'from' | 'when' | 'used'} FilterId
 * @typedef {{ id: FilterId, label: string, value: any, typed: string }} Filter
 * @typedef {{ text: string, words: { word: string, isLast: boolean }[], plain: string[], filters: Filter[] }} Ask   `words` without what says nothing. `plain` has every word
 */

/**
 * @param {string} input
 * @param {{ now?: number, off?: FilterId[], isKindAWord?: boolean, isName?: (name: string) => boolean }} [options]   `off` are filters that the person took away.
 *   `isKindAWord`: “letter” is then a word to look for.
 *   `isName` says whether somebody or a source is called this, because “from scratch” is not a sender
 * @returns {Ask}
 */
export function readAsk(input, { now = Date.now(), off = [], isKindAWord = false, isName = () => true } = {}) {
  const text = String(input || '').slice(0, MAX_CHARS).replace(/\s+/g, ' ').trim();
  let rest = ` ${text} `;
  /** @type {Filter[]} */
  const filters = [];
  const take = (id, label, value, typed, without = typed) => {
    // Without this filter its word says nothing more, but a name is still looked for.
    if (off.includes(id)) ignored.add(id);
    else filters.push({ id, label, value, typed: typed.trim() });
    if (id === 'from' && off.includes(id)) return;
    rest = rest.replace(without, ' ').replace(/\s+/g, ' ');
  };
  const ignored = new Set();
  const isFree = (id) => !ignored.has(id) && !filters.some((one) => one.id === id);
  const hasMore = (without) => wordsIn(rest.replace(without, ' ')).length > 0;

  // Written out, as in a mail program.
  for (const match of text.matchAll(/(?:^|\s)(from|kind|is|type):("[^"]+"|\S+)/gi)) {
    const value = match[2].replace(/"/g, '');
    if (match[1].toLowerCase() === 'from') isFree('from') && take('from', `From ${value}`, value, match[0]);
    else {
      const kind = KINDS.find(({ id, words }) => id === value.toLowerCase() || words.includes(value.toLowerCase()));
      if (kind && isFree('kind')) take('kind', kind.label, kind.id, match[0]);
    }
  }
  if (isFree('when')) {
    for (const [re, read] of TIMES) {
      const match = re.exec(rest);
      if (!match) continue;
      const [from, until] = read(now, match);
      const label = match[0].trim();
      take('when', label[0].toUpperCase() + label.slice(1), { from, until }, match[0]);
      break;
    }
  }
  if (isFree('used')) {
    const use = USES.find(({ re }) => re.test(rest));
    if (use) take('used', use.label, use.id, use.re.exec(rest)[0]);
  }
  if (isFree('kind') && !isKindAWord) {
    // “that video”, “videos about”, “an email from”, or the first word: there it is a kind, and not a subject.
    const match = new RegExp(`(?:\\b(?:that|the|an?|any|my|this|all|some|old)(?: \\p{L}+)? (${KIND_WORDS})(?=\\s)|(?:^ )(${KIND_WORDS})(?= (?:\\p{L}+)))|\\b(${KIND_WORDS})(?= (?:about|from|by|with|where|that|on|of|i|in|to)\\b)${filters.length ? `|^ (${KIND_WORDS}) $` : ''}`, 'iu').exec(rest);
    const typed = match && (match[1] || match[2] || match[3] || match[4]).toLowerCase();
    const kind = typed && KINDS.find(({ words }) => words.includes(typed));
    if (kind && (hasMore(match[0]) || filters.length)) take('kind', kind.label, kind.id, typed, new RegExp(`\\b${typed}\\b`, 'i'));
  }
  if (isFree('from')) {
    const match = /\b(?:from|by|sent by|written by) ((?:the )?[\p{L}\p{N}][\p{L}\p{N}'’&.-]*(?: [\p{Lu}&][\p{L}\p{N}'’&.-]*){0,3})/u.exec(rest);
    const name = match?.[1].replace(/['’]s$/, '');
    if (name && !GLUE.has(name.toLowerCase()) && isName(name)) take('from', `From ${name}`, name, match[0]);
  }

  const plain = wordsIn(rest);
  const telling = plain.filter((word) => !GLUE.has(word) && (word.length > 1 || /\p{N}/u.test(word) || /[^\x00-\x7f]/.test(word)));
  const chosen = telling.length ? telling : filters.length ? [] : plain;
  const last = /\s$/.test(String(input || '')) ? '' : plain.at(-1);
  const words = [...new Set(chosen)].slice(0, MAX_WORDS).map((word) => ({ word, isLast: word === last }));
  return { text, words, plain, filters };
}

/** @param {Ask} ask @param {FilterId} id */
export const filterOf = (ask, id) => ask.filters.find((one) => one.id === id)?.value;

/**
 * Whether the filters let an entry through. A time is that of the entry, or when the person did something with it.
 * @param {Ask} ask
 * @param {{ kind: string, at: number, author?: string, source?: string, saved?: boolean, did?: any, startsAt?: number }} entry
 */
export function fitsFilters(ask, entry) {
  const kind = filterOf(ask, 'kind');
  if (kind && entry.kind !== kind && !(kind === 'note' && entry.hasNote)) return false;
  const used = filterOf(ask, 'used');
  const { did = {} } = entry;
  if (used === 'unfinished' && !(did.played && !did.played.isFinished)) return false;
  if (used === 'saved' && !(entry.saved || did.saved)) return false;
  if (used === 'opened' && !(did.opened || did.played || did.saved || did.answered)) return false;
  if (['played', 'answered'].includes(used) && !did[used]) return false;
  const from = filterOf(ask, 'from');
  if (from) {
    const own = wordsIn(`${entry.author || ''} ${entry.source || ''}`);
    if (!wordsIn(from).filter((word) => word !== 'the').every((word) => own.some((one) => one === word || (word.length > 2 && one.startsWith(word))))) return false;
  }
  const when = filterOf(ask, 'when');
  if (!when) return true;
  const times = used ? [did.opened, did.saved, did.answered, did.played?.at] : [entry.at, did.opened, did.saved, did.answered, did.played?.at];
  return times.some((at) => at >= when.from && at < when.until);
}

/** More than a few words, or a question: then a person describes what they look for. @param {Ask} ask */
export const isDescription = ({ plain, words }) => plain.length >= 4 && words.length >= 1;
