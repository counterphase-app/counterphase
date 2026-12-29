import { isNoReply } from './kinds.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { mailImportance } from '../../shared/importance.js';
import { isForAgent } from './voice.js';

// For dated requests, a prepared draft may acknowledge the request or ask for another time.
const neutralReply = /^(?:thanks for asking[.!]?|could we find another time\?|would another time work\?)$/iu;
const scheduling = /\d|\b(?:calendar|appointment|schedule|today|tomorrow|tonight|noon|midnight|morning|afternoon|evening|time|available|availability|week|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b/iu;

/** Prepared choices use the existing sorter. Timing proposals wait for calendar-backed suggestions. */
export function quickReplies(state, item) {
  const importance = mailImportance(item);
  if (isNoReply(item, state.mail.details[item.id]) || state.isReadOnly || !isForAgent(state, item) || importance.tier !== 'first'
    || item.mail.isAnswered || state.mail.details[item.id]?.conversation?.some(row => row.isMine && row.at >= item.publishedAt)) return [];
  const dated = scheduling.test([importance.question, item.title, item.body].filter(Boolean).join(' '));
  return (item.mail.replies || []).slice(0, 2).flatMap(({ label, text }, index) => {
    if (!label || !text) return [];
    if (dated) return neutralReply.test(text.trim()) ? [{ label: text.trim(), index }] : [];
    return scheduling.test(label + ' ' + text) ? [] : [{ label, index }];
  });
}

export function renderQuickReplies(state, item) {
  const replies = quickReplies(state, item);
  if (!replies.length) return '';
  const designed = state.isServerMode && state.section === 'mail';
  return `<div class="${designed ? 'qrow' : 'quick-replies'}" role="group" aria-label="Suggested replies">${replies.map(({ label, index }) =>
    `<button type="button" class="${designed ? 'qs' : 'btn'}" data-action="mail-quick-reply" data-id="${escapeHtml(item.id)}" data-n="${index}">${escapeHtml(label)}</button>`).join('')}</div>`;
}

export const replyMic = (id) => `<button type="button" class="mic" data-action="mail-reply-dictate" data-id="${escapeHtml(id)}" aria-label="Dictate a reply" title="Dictate a reply">${iconSvg('mic', 16)}</button>`;
