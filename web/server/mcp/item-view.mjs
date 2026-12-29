/** What the item tools can filter, sort and say about an item. Works only on items that came through the agents' door. */
import { socialNetworkLabel, socialNetworkOf } from '../../src/places/feed/socialNetworks.js';
import { waitingMailDeadline } from '../../src/shared/importance.js';
import { CounterphaseError } from '../errors.mjs';
import { cleanLine } from '../text.mjs';

const DAY_WORDS = { yesterday: -1, today: 0, tomorrow: 1 };
const two = (n) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
const bare = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** "2026-12-18" on the clock of the person. */
export function isoDay(at) {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** "2026-12-18T19:30:00+01:00": the clock of the person, with its offset, so that "today" needs no calculation. */
export function isoTime(at) {
  const date = new Date(at);
  const offset = -date.getTimezoneOffset();
  return `${isoDay(at)}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}${offset < 0 ? '-' : '+'}${two(offset / 60)}:${two(offset % 60)}`;
}

/** A day counts from its start for "since" and to its end for "until". */
function readTime(name, value, now) {
  const word = value.trim().toLowerCase();
  const date = new Date(now);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word);
  if (Object.hasOwn(DAY_WORDS, word)) date.setDate(date.getDate() + DAY_WORDS[word]);
  else if (day) date.setFullYear(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  else {
    const at = /^\d{4}-\d{2}-\d{2}t/.test(word) ? Date.parse(value.trim()) : NaN;
    if (Number.isFinite(at)) return at;
  }
  if (!(word in DAY_WORDS) && (!day || isoDay(date) !== word)) {
    throw new CounterphaseError(`"${name}" must be today, tomorrow, yesterday, a day such as 2026-12-18 or an ISO time such as 2026-12-18T09:00.`, 'invalid_request');
  }
  return name === 'since' ? date.setHours(0, 0, 0, 0) : date.setHours(23, 59, 59, 999);
}

const WHEN = (description) => ({ type: 'string', minLength: 5, maxLength: 40, description });

export const FIND_FILTERS = {
  author: { type: 'string', minLength: 1, maxLength: 200, description: 'Only items by this person: part of the name of a writer, the sender of a mail, or a social account or handle. Capitals and accents do not matter' },
  since: WHEN('Only items from this moment on: today, yesterday, a day such as 2026-12-18 or an ISO time. By publication, by arrival for mail, by last change for notes and by time of the event for events'),
  until: WHEN('Only items up to this moment. A day counts to its end. Same forms as since, and tomorrow'),
  network: { type: 'string', enum: ['x', 'bluesky', 'mastodon'], description: 'Only posts from this social network' },
  waiting: { type: 'boolean', description: 'true: only mail in the inbox that waits for the person, unanswered. false: everything else' },
  hasNote: { type: 'boolean', description: 'true: only items with a note of the person, and standalone notes. false: only items without one' },
};
export const SORT = {
  type: 'string', enum: ['feed', 'newest', 'soonest'],
  description: 'feed: as the person sees them. newest: latest first by publication, or by last change of the note with hasNote true or kind note. When something was saved is not known here. soonest: events by start. Events are soonest first unless you choose another',
};

/** Mail in the inbox that the sorting put under "Waiting for you" and that nobody answered. */
export const isWaiting = (item) => item.kind === 'mail' && item.status === 'active' && !item.hiddenBy && !item.lowered && Boolean(item.mail)
  && (!item.mail.box || item.mail.box === 'inbox') && !item.mail.isAnswered
  && (item.mail.lane ? item.mail.lane === 'matters' : item.mail.group === 'reply');

export const dueOf = (item) => {
  const due = Number.isFinite(item.mail?.due) ? item.mail.due : waitingMailDeadline(item);
  return Number.isFinite(due) ? due : undefined;
};

const hasNote = (item) => item.kind === 'note' || Boolean(item.userNote);
const noteTimeOf = (item) => (item.kind === 'note' ? item.writtenAt : item.noteUpdatedAt);
const spanOf = (item) => {
  if (item.kind === 'event') return [item.extra?.startsAt, Math.max(item.extra?.startsAt, (item.extra?.endsAt ?? item.extra?.startsAt) - 1)];
  const at = item.kind === 'note' ? noteTimeOf(item) : item.publishedAt;
  return [at, at];
};

/** @param {any[]} items @param {Record<string, any>} filters */
export function filterItems(items, { status, kind, source, saved, pinned, addedToBrief, read, author, since, until, network, waiting, hasNote: withNote }, now = Date.now()) {
  const from = since === undefined ? undefined : readTime('since', since, now);
  const to = until === undefined ? undefined : readTime('until', until, now);
  const who = author === undefined ? undefined : bare(author).replace(/^@/, '');
  const sourceOf = (item) => bare(cleanLine(item.sourceLabel, 200));
  const wanted = source === undefined ? undefined : bare(source);
  // The whole name wins, so that "Tide" does not also bring "Tideline" when there is a source called Tide.
  const isWhole = wanted !== undefined && items.some((item) => sourceOf(item) === wanted);
  return items.filter((item) => {
    const [starts, ends] = spanOf(item);
    return (status === 'any' || (status === 'hidden' ? Boolean(item.hiddenBy) : item.status === status && !item.hiddenBy)) &&
      (kind === undefined || item.kind === kind) &&
      (wanted === undefined || (isWhole ? sourceOf(item) === wanted : sourceOf(item).includes(wanted))) &&
      (who === undefined || [item.author, item.extra?.handle, ...(item.kind === 'social' ? [item.sourceLabel] : [])].some((name) => bare(name).includes(who))) &&
      (from === undefined || ends >= from) &&
      (to === undefined || starts <= to) &&
      (network === undefined || socialNetworkOf(item) === network) &&
      (waiting === undefined || isWaiting(item) === waiting) &&
      (withNote === undefined || hasNote(item) === withNote) &&
      (saved === undefined || Boolean(item.saved) === saved) &&
      (pinned === undefined || Boolean(item.pinned) === pinned) &&
      (addedToBrief === undefined || Boolean(item.briefDay) === addedToBrief) &&
      (read === undefined || Boolean(item.read) === read);
  });
}

/** `sort` undefined keeps the order it has, except for events. */
export function sortItems(items, { sort, kind, hasNote: withNote }) {
  const by = sort || (kind === 'event' ? 'soonest' : 'feed');
  if (by === 'feed') return items;
  const startOf = (item) => item.extra?.startsAt ?? Infinity;
  if (by === 'soonest') return [...items].sort((a, b) => (startOf(a) === startOf(b) ? 0 : startOf(a) - startOf(b)));
  const timeOf = (item) => (withNote || kind === 'note' ? noteTimeOf(item) : spanOf(item)[0]) ?? 0;
  return [...items].sort((a, b) => timeOf(b) - timeOf(a));
}

/** What a list says about an event, a mail, a post and a note, apart from what every item has. */
export function details(item) {
  const { kind, extra = {}, mail } = item;
  const text = (value, max) => cleanLine(String(value ?? ''), max);
  const noteAt = noteTimeOf(item);
  const out = {};
  if (kind === 'event' && Number.isFinite(extra.startsAt)) {
    // The end of a day is the start of the next one.
    Object.assign(out, extra.allDay
      ? { starts: isoDay(extra.startsAt), ends: isoDay(Math.max(extra.startsAt, (extra.endsAt ?? extra.startsAt) - 1)), allDay: true }
      : { starts: isoTime(extra.startsAt), ...(Number.isFinite(extra.endsAt) ? { ends: isoTime(extra.endsAt) } : {}) });
    if (extra.place || extra.location) out.place = text(extra.place || extra.location, 200);
  }
  if (kind === 'mail' && mail) {
    const due = isWaiting(item) ? dueOf(item) : undefined;
    Object.assign(out, {
      ...(mail.box ? { box: text(mail.box, 60) } : {}), waiting: isWaiting(item), answered: Boolean(mail.isAnswered),
      ...(mail.ask ? { asks: text(mail.ask, 300) } : {}), ...(due ? { answerBy: isoTime(due) } : {}),
      ...(mail.count > 1 ? { mailsInConversation: mail.count } : {}), ...(mail.hasFiles ? { hasFiles: true } : {}),
    });
  }
  if (kind === 'social') {
    const network = socialNetworkOf(item);
    if (network) out.network = socialNetworkLabel(network);
    if (extra.handle) out.handle = text(extra.handle, 200);
  }
  if (hasNote(item) && Number.isFinite(noteAt)) out.noteChanged = isoTime(noteAt);
  return out;
}
