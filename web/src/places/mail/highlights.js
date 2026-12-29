import { contextButtons } from '../ask/context.js';
import { escapeHtml } from '../../shared/html.js';
import { hasForwardedHeader, isReplyAttribution } from './quotes.js';
import { senderName } from './views.js';

export const INBOX_LOOKS = Object.freeze({ inbox: 'Inbox', highlights: 'Highlights', newest: 'Newest first' });
export const isInboxLook = (value) => Object.hasOwn(INBOX_LOOKS, value);
export const inboxLookOf = (state) => isInboxLook(state.mail?.inboxLook) ? state.mail.inboxLook : 'inbox';

const DAY = 86_400_000;
const CARD_LIMIT = 8;
const urgentSubject = /\b(?:urgent|action required|response required|reply by|deadline|payment (?:failed|declined)|unauthori[sz]ed)\b/i;
const offerSubject = /\b(?:sale|discount|special offer|last chance|off today)\b/i;
const request = /^(?:please\s+|(?:could|can|would) you\s+)(?:confirm|reply|respond|rsvp|send|return|submit|complete|sign|provide|let us know)\b/i;
const date = /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|(?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)|\d{1,2}[:.]\d{2}(?:\s*[ap]m)?|noon|midnight)\b/i;
const dateAtStart = new RegExp(`^${date.source}`, date.flags);
const deadline = /\b(?:by|before|no later than|on)\s+(?:the\s+)?/gi;
const promotion = /\b(?:sale|discount|offer|coupon|promo(?:tion)?|shop now|save \d+|\d+% off|subscribe|unsubscribe)\b/i;
const change = /\b(?:finish(?:es)?|start(?:s)?|close(?:s)?|open(?:s)?|moves?|changed?|rescheduled|cancelled|instead)\b/i;
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function signal(item, now) {
  if (item.pinned || item.sectionChoice === 'matters') return 3;
  const { mail, publishedAt, title } = item;
  if (item.lowered || !mail || mail.isAnswered
      || !Number.isFinite(publishedAt) || publishedAt > now || now - publishedAt >= 7 * DAY) return 0;
  if (datedRequest(item)) return 2;
  if (mail.isAutomatedOrBulk) return 0;
  if (urgentSubject.test(title) && !offerSubject.test(title)) return 2;
  return mail.isReply ? 1 : 0;
}

/** Pick from the Inbox review's already admitted, account-scoped rows. */
export function highlightRows(items, openedId, now) {
  const ranked = items.map((item) => ({ item, rank: signal(item, now) }))
    .filter(({ item, rank }) => item.mail?.account && (rank || item.id === openedId))
    .sort((a, b) => Number(b.item.id === openedId) - Number(a.item.id === openedId)
      || b.rank - a.rank || b.item.publishedAt - a.item.publishedAt);
  return ranked.slice(0, CARD_LIMIT).map(({ item }) => item)
    .sort((a, b) => b.publishedAt - a.publishedAt);
}

function ownText(item) {
  const lines = String(item.body || '').split(/\r?\n/);
  const ownWords = [];
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (/^(?:>|--$|From:)/i.test(line) || hasForwardedHeader(line)) break;
    if (/^On\s/i.test(line) && [1, 2, 3, 4].some((length) => isReplyAttribution(lines.slice(index, index + length).join(' ').split(/(?<=wrote:)/i)[0]))) break;
    if (!line || !/^(?:hi|hello|dear)\b[^.!?]{0,55},?$/i.test(line)) ownWords.push(line);
  }
  return ownWords.join('\n').trim();
}

function datedRequest(item) {
  if (offerSubject.test(item.title) || promotion.test(item.title)) return '';
  const passages = ownText(item).split(/(?<=[.!?])\s+|\n\s*\n/)
    .map((text) => text.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const index = passages.findIndex((text) => request.test(text) && !promotion.test(text)
    && [...text.matchAll(deadline)].some((match) => dateAtStart.test(text.slice(match.index + match[0].length))));
  if (index < 0) return '';
  const context = (text) => text && change.test(text) && date.test(text) && !promotion.test(text);
  return [
    context(passages[index - 1]) && passages[index - 1],
    passages[index],
    context(passages[index + 1]) && passages[index + 1],
  ].filter(Boolean).join(' ');
}

function excerptOf(item) {
  const pertinent = datedRequest(item);
  if (pertinent) return pertinent;
  const words = ownText(item).replace(/\s+/g, ' ');
  if (words.length <= 220) return words;
  const clipped = words.slice(0, 220);
  return `${clipped.lastIndexOf(' ') > 0 ? clipped.trimEnd().replace(/\s+\S*$/, '') : clipped}…`;
}

export function renderMailHighlights(state, items) {
  if (!items.length) return '<div class="list-end"><h2>No highlights</h2><p>Choose Newest first to see your inbox by date.</p></div>';
  return `<div class="mail-highlights">${items.map((item) => {
    const id = escapeHtml(item.id);
    const subject = escapeHtml(item.title || '(No subject)');
    const sender = escapeHtml(senderName(item) || 'Unknown sender');
    const account = escapeHtml(item.sourceLabel || '');
    const excerpt = excerptOf(item);
    const date = new Date(item.publishedAt);
    const selected = state.selectedItem?.id === item.id;
    return `<article draggable="${!state.isReadOnly && !item.private}" class="mail-highlight item-card${selected ? ' is-selected' : ''}" data-key="highlight-${id}" data-id="${id}">
      <div class="mail-highlight-meta">
        ${Number.isFinite(date.getTime()) ? `<time datetime="${date.toISOString()}">${dateFormat.format(date)}</time>` : ''}
        ${item.pinned ? '<span>Pinned</span>' : item.mail?.isReply ? '<span>Reply</span>' : ''}
      </div>
      <h2>${subject}</h2>
      <p class="mail-highlight-sender">${sender}${account ? ` · ${account}` : ''}</p>
      ${excerpt ? `<blockquote>${escapeHtml(excerpt)}</blockquote>` : ''}
      <div class="mail-highlight-actions">
        <button class="text-btn" type="button" data-action="select-item" data-id="${id}" aria-current="${selected}" aria-label="Open original · ${subject}">Open original</button>
        ${state.isReadOnly ? '' : `<button class="text-btn" type="button" data-action="mail-highlight-reply" data-id="${id}" aria-label="Reply · ${subject}">Reply in reader</button>`}
      </div>
      ${contextButtons(state,item)}
    </article>`;
  }).join('')}</div>`;
}
