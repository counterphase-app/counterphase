/**
 * What a rule is about, as plain facts of an item, and how that reads in words. Used by the server, and by the page
 * when it has no server. No network, no AI, and no text of an item ever changes a rule.
 *
 * @typedef {{ by: 'source', value: string, label: string } | { by: 'creator', value: string } | { by: 'sender', value: string, label?: string }
 *   | { by: 'words', value: string[] } | { by: 'format', value: string } | { by: 'longer' | 'shorter', value: number }
 *   | { by: 'topic' | 'labelTopic' | 'subject' | 'angle', value: string } | { by: 'item', value: string[] }} Fact
 */
import { matchItemAgainstInterests, tokenizeText } from '../../state/interests.js';

export const ANGLE_WORDS = Object.freeze({
  rumour: 'rumours and leaks', announcement: 'announcements', release: 'releases and updates', review: 'reviews', guide: 'how-to guides',
  analysis: 'analysis', opinion: 'opinion', deal: 'deals', event: 'events and results',
});

const WORDS_PER_MINUTE = 230;
export const FORMATS = Object.freeze({
  mail: { one: 'email', many: 'email' },
  reading: { one: 'article', many: 'articles' },
  podcast: { one: 'episode', many: 'episodes' },
  video: { one: 'video', many: 'videos' },
  social: { one: 'post', many: 'posts' },
  event: { one: 'event', many: 'events' },
});

/** Whole words in their order, without capitals, accents and signs. */
const plain = (text) => ` ${tokenizeText(String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '')).join(' ')} `;
export const names = (text, name) => plain(name).trim() !== '' && plain(text).includes(plain(name));
export const sameName = (a, b) => plain(a) === plain(b);

export function minutesOf(item) {
  const seconds = item.durationSec || item.media?.durationSec;
  if (seconds) return Math.round(seconds / 60);
  if (item.kind !== 'reading' || !item.body) return undefined;
  return Math.round(item.body.split(/\s+/).length / WORDS_PER_MINUTE);
}

/** The address, its domain, or the name that the mail shows. `amazon` also finds `mail.amazon.co.uk`. */
function isSender({ sender = '', author = '' }, value) {
  const wanted = value.toLowerCase();
  if (wanted.includes('@')) return wanted.startsWith('@') ? sender.endsWith(wanted) || sender.endsWith(`.${wanted.slice(1)}`) : sender === wanted;
  const domain = sender.split('@')[1] || '';
  return (wanted.includes('.') ? domain === wanted || domain.endsWith(`.${wanted}`) : domain.split('.').slice(0, -1).includes(plain(wanted).trim().replaceAll(' ', '')))
    || names(author.replace(/<[^>]*>\s*$/, ''), value);
}

/**
 * @param {Fact} fact
 * @param {any} item   As clients see it. On the server also with `sources` (addresses or source ids) and `sender`
 */
export function fits({ by, value }, item) {
  if (by === 'source') return (item.sources || [item.sourceLabel]).includes(value);
  if (by === 'creator') return names(item.author, value) || names(item.title, value);
  if (by === 'sender') return item.kind === 'mail' && isSender(item, value);
  if (by === 'words') return value.some((word) => names(item.title, word));
  if (by === 'format') return item.kind === value;
  if (by === 'longer') return minutesOf(item) > value;
  if (by === 'shorter') return minutesOf(item) < value;
  if (by === 'subject') return Boolean(item.subjects?.some((name) => sameName(name, value)));
  if (by === 'labelTopic') return Boolean(item.topic && sameName(item.topic, value));
  if (by === 'angle') return item.angle === value;
  if (by === 'item') return value.includes(item.id);
  // An AI named its subjects from the whole text.
  if (by === 'topic' && item.subjects?.some((name) => sameName(name, value))) return true;
  // A passing mention in a long text does not make an item about a topic.
  const { title, gist, chips, sourceLabel, author } = item;
  return by === 'topic' && matchItemAgainstInterests({ title, gist, chips, sourceLabel, author }, [value]) !== null;
}

/** @param {Fact[]} facts */
export const fitsAll = (facts, item) => facts.every((fact) => fits(fact, item));

const minutes = (count) => `${count} ${count === 1 ? 'minute' : 'minutes'}`;
const anyOf = (list) => list.map((word) => `“${word}”`).join(' or ');

/** "videos over 20 minutes from Harbour Lab". @param {{ what: Fact[], about?: string }} rule */
export function describeWhat({ what, about }) {
  const of = (by) => what.find((fact) => fact.by === by)?.value;
  const labelOf = (by) => what.find((fact) => fact.by === by)?.label;
  const source = labelOf('source');
  const sender = labelOf('sender') || of('sender');
  const label = of('subject') || of('labelTopic');
  const angle = ANGLE_WORDS[of('angle')];
  if (label && angle) return `${angle} about ${label}`;
  const name = source || of('creator') || of('topic') || label || about;
  if (of('item')) return 'this story';
  if (what.length + (about ? 1 : 0) === 1 && name) return name;
  const noun = FORMATS[of('format')]?.many || (sender ? 'email' : 'anything');
  const isClause = /^(?:where|that|which|who|in which|with|made|when)\b/i.test(about || '');
  const parts = [
    !about ? noun : isClause ? `${noun} ${about}` : of('format') ? `${about} (${noun})` : about,
    of('longer') !== undefined && `over ${minutes(of('longer'))}`,
    of('shorter') !== undefined && `under ${minutes(of('shorter'))}`,
    of('topic') && `about ${of('topic')}`,
    (source || sender) && `from ${source || sender}`,
    of('creator') && `with ${of('creator')}`,
    of('words') && `with ${anyOf(of('words'))} in the ${of('format') === 'mail' || sender ? 'subject' : 'title'}`,
  ];
  return parts.filter(Boolean).join(' ');
}

const LEADS = { more: 'More of', less: 'Less of', never: 'Never' };
/** "Less of Harbour Lab". */
export const describeRule = (rule) => rule.mute?.label || `${LEADS[rule.effect]} ${describeWhat(rule)}`;
