/** One agent message rendered in place: question, alert or result. All agent text is hostile and escaped. */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { ago } from '../progress/model.js';

const FOLD_CHARS = 280;
const FOLD_LINES = 4;

/** Render message text, folding long bodies into a disclosure so one message cannot push the Brief off screen. */
export function renderMessageBody(text) {
  if (!text) return '';
  const str = String(text);
  const lines = str.split('\n');
  if (str.length <= FOLD_CHARS && lines.length <= FOLD_LINES) {
    return `<span class="msg-body">${escapeHtml(str)}</span>`;
  }
  const preview = lines.slice(0, 2).join(' ').slice(0, 140).trim();
  return `<details class="msg-body-fold"><summary><span class="msg-body-preview">${escapeHtml(preview)}…</span> <span class="msg-body-more">Show more</span></summary><span class="msg-body">${escapeHtml(str)}</span></details>`;
}

/** Safe external link: shows its address, opens only on a click, loads nothing. */
export function renderMessageLink(link) {
  if (typeof link !== 'string' || !/^https?:\/\//i.test(link)) return '';
  const safe = escapeHtml(link);
  return `<a href="${safe}" target="_blank" rel="noopener noreferrer" class="msg-link">${iconSvg('link', 13)}<span>${safe}</span></a>`;
}

/** Small meta line: urgency, project, sender, age. */
export function renderMessageMeta(item, now = Date.now()) {
  return [
    item.priority === 'urgent' ? '<span class="msg-urgent">Urgent</span>' : '',
    item.project ? `<span class="msg-proj">${escapeHtml(item.project)}</span>` : '',
    item.from ? escapeHtml(item.from) : '',
    item.at ? escapeHtml(ago(item.at, now)) : '',
  ].filter(Boolean).join(' · ');
}

/**
 * Answer buttons, free-text reply form, Dismiss and (for questions) Remove. This returns the
 * inner controls without the outer `.msg-controls` wrapper so the Brief and Agent progress can
 * each place it in their own layout.
 */
export function renderMessageControls(state, item, { withRemove = false } = {}) {
  if (state.isReadOnly) return '';
  const isQuestion = item.kind === 'question';
  const busy = state.messages?.busyId === item.messageId;
  const buttons = (item.actions || []).map(({ label }, at) =>
    `<button type="button" class="btn ${at === 0 && isQuestion ? 'is-first' : ''}" data-action="${isQuestion ? 'msg-answer' : 'msg-dismiss'}" data-id="${escapeHtml(item.messageId)}" data-answer="${escapeHtml(label)}"${item.revision ? ` data-revision="${escapeHtml(item.revision)}"` : ''} ${busy ? 'disabled' : ''}>${escapeHtml(label)}</button>`,
  ).join('');

  const freeTextForm = isQuestion && item.allowFreeText
    ? `<form class="msg-reply-form" data-form="msg-reply-form" data-id="${escapeHtml(item.messageId)}"${item.revision ? ` data-revision="${escapeHtml(item.revision)}"` : ''}>
         ${withMic(`<input type="text" name="answer" class="field msg-reply-input" data-draft="msg-reply:${escapeHtml(item.messageId)}" maxlength="2000" autocomplete="off" placeholder="Write an answer" aria-label="Answer to ${escapeHtml(item.title)}" ${busy ? 'disabled' : ''} />`, { ai: false })}
         <button type="submit" class="btn is-first" ${busy ? 'disabled' : ''}>Answer</button>
       </form>`
    : '';

  const removeBtn = isQuestion && withRemove
    ? `<button type="button" class="btn is-quiet" data-action="msg-remove" data-id="${escapeHtml(item.messageId)}" ${busy ? 'disabled' : ''}>Remove</button>`
    : '';

  if (!buttons && !freeTextForm && !removeBtn) return '';
  const acts = buttons || removeBtn ? `<div class="need-acts msg-acts">${buttons}${removeBtn}</div>` : '';
  return `${acts}${freeTextForm}`;
}

/**
 * One message card for the Brief's "Needs you" and other in-place lists. Question cards answer
 * without leaving the page; alert and result cards only dismiss.
 */
export function renderMessageItem(state, item) {
  const isQuestion = item.kind === 'question';
  const isAlert = item.kind === 'alert';
  const icon = isQuestion ? 'ask' : isAlert ? 'need' : 'check';
  const tone = isQuestion ? 'voice' : isAlert ? 'overdue' : 'agents';
  const kindClass = isQuestion ? 'is-question' : isAlert ? 'is-alert' : 'is-result';
  const seenClass = item.state === 'seen' ? ' is-seen' : '';
  const meta = renderMessageMeta(item);
  const controls = renderMessageControls(state, item, { withRemove: isQuestion });

  return `
    <article class="need msg-need ${kindClass}${seenClass}" data-key="${escapeHtml(item.id)}" data-message-id="${escapeHtml(item.messageId)}" data-state="${escapeHtml(item.state || '')}">
      <div class="open">
        <span class="avatar medium tone-${tone}" aria-hidden="true">${iconSvg(icon, 17)}</span>
        <span class="day-text">
          <span class="item-title">${escapeHtml(item.title)}</span>
          ${renderMessageBody(item.detail ?? item.text ?? '')}
          ${renderMessageLink(item.link)}
          ${meta ? `<span class="day-sub">${meta}</span>` : ''}
        </span>
      </div>
      ${controls ? `<div class="msg-controls">${controls}</div>` : ''}
    </article>`;
}
