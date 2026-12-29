import { isNoReply, isSelfNote, mailKind } from '../places/mail/kinds.js';
import { matchItemAgainstInterests, normalizeInterestKey } from '../state/interests.js';
import { addressesIn, siteName, withoutAddresses } from './itemType.js';

/** @typedef {{tier: 'first'|'second'|'third', reason?: string, evidence?: string[], question?: string, action?: 'open', deadline?: {at: number, passage: string}}} Importance */

const generalTopics = new Set([
  'news', 'general news', 'world', 'world news', 'current affairs', 'politics', 'technology',
  'tech', 'science', 'design', 'business', 'programming', 'culture', 'entertainment', 'sport', 'sports',
]);

export const isSpecificFeedInterest = interest => typeof interest === 'string' && !generalTopics.has(normalizeInterestKey(interest));

/** A high score alone is insufficient. Resolve evidence from the current stated interests. @returns {Importance} */
export function feedImportance(item, rank, interests) {
  if (rank === 2) return { tier: 'third' };
  if (rank !== 0 || item.lowered || item.private || item.localLabel?.localOnly) return { tier: 'second' };
  const choices = [...(Array.isArray(interests) ? interests : []), item.priorityInterest]
    .filter(isSpecificFeedInterest);
  // Evidence must come from the source, independently of the model's tags or summary.
  const match = matchItemAgainstInterests({ id: item.id, title: feedTitle(item), body: item.body, transcript: item.transcript }, choices);
  if (!match?.explanation) return { tier: 'second' };
  return {
    tier: 'first', reason: match.explanation,
    evidence: [item.id, ...match.matchedInterests.map(({ interest }) => `interest:${interest}`)],
    action: 'open',
  };
}

// These inputs move independently of the clock. Reuse the result until its source deadline.
const mailImportanceByItem = new WeakMap();

/** @returns {Importance} */
export function mailImportance(item, now = Date.now(), detail) {
  const inputs = [
    item.id, item.title, item.author, item.body, item.publishedAt, item.private, item.lowered,
    item.localLabel?.localOnly, item.activeParcel, item.personFavourite, item.mail?.isSelf,
    item.mail?.group, item.mail?.lane, item.mail?.category, item.mail?.displayCategory,
    item.mail?.isAnswered, item.mail?.canFeatureReply, item.mail?.sourceAction, item.mail?.sourceQuestion,
    item.mail?.sourceDeadline?.at, item.mail?.sourceDeadline?.passage, detail?.from?.address, detail?.replyTo?.address,
  ];
  const cached = mailImportanceByItem.get(item);
  if (cached && inputs.every((input, index) => Object.is(input, cached.inputs[index]))) {
    const expired = cached.deadline?.at <= now;
    if (expired === cached.expired) return cached.result;
  }
  const deadline = mailRequestDeadline(item);
  const expired = deadline?.at <= now;
  const result = deriveMailImportance(item, detail, expired, deadline);
  mailImportanceByItem.set(item, { inputs, result, expired, deadline });
  return result;
}

/** @returns {Importance} */
function deriveMailImportance(item, detail, expired, deadline) {
  const { mail } = item;
  const kind = mailKind(item);
  if (!mail || isSelfNote(item) || ['newsletter', 'promotion'].includes(kind) || item.private
    || item.localLabel?.localOnly || item.lowered || mail.isAnswered) return { tier: 'second' };
  if (expired) return { tier: 'second' };
  const canReply = !isNoReply(item, detail) && mail.group === 'reply' && mail.canFeatureReply === true;
  const request = mail.sourceAction || sourceMailAction(`${item.title || ''}\n${item.body || item.gist || ''}`);
  if (!canReply && !request && !item.personFavourite) return { tier: 'second' };
  const question = canReply
    ? (typeof mail.sourceQuestion === 'string' && mail.sourceQuestion.endsWith('?') ? mail.sourceQuestion : sourceQuestion(item.body))
    : '';
  return {
    tier: 'first', ...(question ? { question } : {}), ...((question || request) ? { reason: question || request } : {}),
    evidence: [item.id], action: 'open', ...(deadline ? { deadline } : {}),
  };
}

/** Recover explicit non-reply actions from current source text, including older model records. */
export function sourceMailAction(text) {
  const current = unquoted(text);
  if (/\b(?:no (?:further )?action (?:is )?(?:needed|required)|you do not need to reply|no need to reply|paid in full|(?:will|to) be (?:automatically )?(?:debited|charged|collected)|direct debit is set|do not pay)\b/iu.test(current)) return '';
  for (const passage of current.split(/[\r\n]+|(?<=[.!?])\s+/u)) {
    if (passage.length > 220) continue;
    const collection = /\b(?:needs?\s+a\s+delivery\s+choice|(?:please\s+)?(?:pick|choose|select|book|schedule|reschedule)\s+(?:a\s+)?(?:new\s+)?(?:delivery|collection|pickup|pick-up)\b|(?:parcel|package|shipment)\b.{0,60}\b(?:ready for (?:collection|pick-?up)|awaiting collection)\b|(?:collect|pick up)\s+(?:it|your\s+(?:parcel|package|shipment))\s+(?:by|before|within)\b|\bor\s+it\s+(?:goes|will\s+be\s+sent)\s+back\b)/iu;
    const beHome = /\b(?:someone\s+must\s+be\s+home|must\s+be\s+(?:home|in|present)\s+to\s+sign|signature\s+(?:is\s+)?required|(?:be\s+home|need\s+to\s+be\s+in)\s+to\s+(?:sign|receive))\b/iu;
    const payment = /\b(?:(?:payment|balance|invoice)\s+(?:is\s+)?(?:overdue|due (?:by|on|before|today|tomorrow|within))|please (?:pay|settle)\s+(?:the|your|this)\s+(?:invoice|bill|balance))\b/iu;
    const attendance = /\b(?:(?:please|kindly)\s+(?:rsvp|confirm(?:\s+(?:your|by|if))?)|confirm\s+your\s+(?:appointment|booking|reservation|check-?up|attendance|order)|rsvp\s+(?:by|before|today|tomorrow))\b/iu;
    if (collection.test(passage) || beHome.test(passage) || payment.test(passage) || attendance.test(passage)) return passage.trim();
  }
  return '';
}

const deadlineByItem = new WeakMap();

export function mailRequestDeadline(item) {
  const supplied = item.mail?.sourceDeadline;
  if (Number.isFinite(supplied?.at)) return supplied;
  const { body, publishedAt } = item;
  const cached = deadlineByItem.get(item);
  if (cached && cached.body === body && cached.publishedAt === publishedAt) return cached.deadline;
  const deadline = relativeSourceDeadline(body, publishedAt);
  deadlineByItem.set(item, { body, publishedAt, deadline });
  return deadline;
}

/** Extract a short, explicit request from the current message, excluding quoted replies and signatures. */
export function sourceQuestion(text) {
  const current = unquoted(text);
  const questions = current.match(/(?:^|[.!?\n]\s*)(?:(?:could|can|would|will|do|did|are|have)\s+you|(?:can|could|shall) we|(?:would|does) [^?\n]{1,90}?(?: (?:suit you|work for you)| be (?:okay|ok|convenient) for you)|(?:peux|pourrais)-tu|(?:pouvez|pourriez)-vous)\b[^?\n]{0,175}\?/giu);
  return questions?.[0]?.replace(/^[.!?\s]+/u, '') || '';
}

/** Resolve an explicit relative cutoff against the message's local arrival date. */
export function relativeSourceDeadline(text, receivedAt) {
  if (!Number.isFinite(receivedAt)) return undefined;
  const matches = [...unquoted(text).matchAll(/\b(?:by|before|until|till)\s+(?:around\s+)?(?:(today|tomorrow)\s+at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?:\s+(today|tomorrow))?\b(?=$|[ \t]*(?:[.!?,;)]|\r?\n))/giu)];
  const [match] = matches;
  if (matches.length !== 1 || Boolean(match[1]) === Boolean(match[4])) return undefined;
  const day = new Date(receivedAt);
  if ((match[1] || match[4]).toLowerCase() === 'tomorrow') day.setDate(day.getDate() + 1);
  return { at: day.setHours(Number(match[2]), Number(match[3]), 0, 0), passage: match[0] };
}

function unquoted(text) {
  return String(text || '').split(/(?:^|\n)\s*(?:>|On [^\n]+ wrote:|Le [^\n]+ a écrit\s*:|(?:Begin forwarded message:|[- ]{2,}(?:Forwarded|Original) message[- ]*)|--\s*(?:\n|$))/u)[0];
}

const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const waitingDay = `today|tomorrow|${weekdays.join('|')}`;
const waitingTime = String.raw`(?:noon|midnight|(?:1[0-2]|0?[1-9])(?::[0-5]\d)?[ \t]*[ap]m|(?:[01]?\d|2[0-3]):[0-5]\d)`;
const waitingCutoff = new RegExp(
  String.raw`\b(by|before|until|till)[ \t]+(?:(${waitingTime})[ \t]+(${waitingDay})|(${waitingDay})(?:[ \t]+at[ \t]+(${waitingTime}))?)(?=$|[ \t]*(?:[.!?,;)]|\r?\n)|[ \t]+(?:so|if|because)\b)`,
  'giu',
);

/** A local cutoff for ordering the Brief's waiting rows, including day-only requests. */
export function waitingMailDeadline(item) {
  const known = mailRequestDeadline(item)?.at;
  if (Number.isFinite(known) || !Number.isFinite(item.publishedAt)) return known;

  const matches = [...unquoted(item.body || item.excerpt || item.gist).matchAll(waitingCutoff)];
  if (matches.length !== 1) return undefined;
  const [, relation, timeFirst, dayLast, dayFirst, timeLast] = matches[0];
  const day = (dayFirst || dayLast).toLowerCase();
  const time = (timeFirst || timeLast || '').toLowerCase();
  const received = new Date(item.publishedAt);
  const offset = day === 'today' ? 0 : day === 'tomorrow' ? 1 : (weekdays.indexOf(day) - received.getDay() + 7) % 7;
  received.setDate(received.getDate() + offset);
  if (!time) return relation.toLowerCase() === 'before' ? received.setHours(0, 0, 0, 0) : received.setHours(23, 59, 59, 999);
  if (time === 'noon' || time === 'midnight') return received.setHours(time === 'noon' ? 12 : 0, 0, 0, 0);
  const [, hours, minutes, period] = /^(\d{1,2})(?::(\d{2}))?[ \t]*([ap]m)?$/.exec(time);
  const hour = Number(hours);
  return received.setHours(period ? hour % 12 + (period === 'pm' ? 12 : 0) : hour, Number(minutes || 0), 0, 0);
}

/** Only promote a proposed deadline when the message gives that exact local date and time. */
export function sourceDeadline(text, at) {
  if (!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) return undefined;
  const local = new Date(at);
  const stamp = new Date(at - local.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  for (const line of unquoted(text).split(/\r?\n/u)) {
    const match = line.match(/\b(?:due|by|before)\s+(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?=$|[ \t]*[.,!?;)])/iu);
    if (match && match[1] + 'T' + match[2] === stamp) return { at, passage: match[0] };
  }
  return undefined;
}

/** Name bare-address feed items without changing other titles. */
export function titleWithoutAddress(item) {
  const raw = item.title || '';
  return /https?:\/\//i.test(raw)
    ? withoutAddresses(raw) || withoutAddresses(item.linkedArticle?.title || item.extra?.link?.title) || siteName(addressesIn(raw)[0] || item.sourceUrl) || (item.kind === 'social' ? 'Post' : 'Article')
    : raw;
}

export function feedTitle(item) {
  const title = titleWithoutAddress(item);
  for (const source of [item.sourceLabel, item.sourceLabel?.replace(/ \(via Google News\)$/iu, ""), item.author]) {
    if (!source?.trim()) continue;
    for (const separator of [' - ', ' – ', ' — ', ' | ']) {
      const suffix = separator + source.trim();
      if (title.length > suffix.length && title.toLowerCase().endsWith(suffix.toLowerCase())) {
        return title.slice(0, -suffix.length).trimEnd();
      }
    }
  }
  return title;
}
