/**
 * Reply suggestions (reply options, part B): ways to answer, a reply written for a few words, and the person's own reply
 * written again shorter, warmer or more formal. Nothing is asked before a click, what comes back goes into the draft with
 * Undo, and nothing is sent by itself. Only for mail the agent may see, and for a new mail from an account shared with it.
 */
import { accountsOf, isWithAgent } from './list.js';
import { isForAgent } from './voice.js';
import { withMic } from '../../shared/dictation/mic.js';
import { hasOwnText } from './signature.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';

export const RESTYLES = [['shorter', 'Shorter'], ['warmer', 'Warmer'], ['formal', 'More formal'], ['again', 'Try again']];

/**
 * What a suggestion for this draft may be about: the mail it answers, or the account a new mail is from. With `why` when
 * the agent may not help here, for the quiet line that says so.
 * @returns {{ id?: string, account?: string, subject?: string, why?: string } | null}
 */
export function assistTarget(state, one) {
  if (!one || one.draft.state !== 'draft' || one.conflict || one.isAsked || state.isReadOnly || !state.server?.ai) return null;
  if (one.draft.forward) return null;
  if (one.draft.reply) {
    const item = state.items?.find((each) => each.id === one.draft.reply.id);
    if (!item) return null;
    if (isForAgent(state, item)) return { id: item.id };
    return { why: item.private ? 'This mail is private, so your agent doesn’t suggest replies to it.' : 'This account isn’t shared with your agent, so it doesn’t suggest replies here.' };
  }
  const account = accountsOf(state).find(({ source }) => source === one.fields.account);
  if (!account) return null;
  return isWithAgent(account) ? { account: account.source, subject: one.fields.subject || '' } : { why: 'This account isn’t shared with your agent, so it doesn’t help write from it.' };
}

const quiet = (action, id, label, more = '') => `<button type="button" class="btn quiet" data-action="${action}" data-id="${escapeHtml(id)}" ${more}>${label}</button>`;

/** @param {any} state @param {string} id   The draft */
export function renderAssist(state, id) {
  const one = state.mail.drafts[id];
  const target = assistTarget(state, one);
  if (!target) return '';
  if (target.why) return `<p class="reply-assist is-off">${iconSvg('lock', 13)}<span>${escapeHtml(target.why)}</span></p>`;
  const { busy = '', intents = [], say = '', note = '', error = '', isFresh = false } = one.assist || {};
  const hasText = hasOwnText(state, one);
  const changes = hasText && !isFresh;
  const hint = changes ? 'Say what to change' : target.id ? 'Say what to reply' : 'Say what to write';
  // The field stays while the agent writes, so the keyboard stays where it was.
  const field = withMic(`<input id="assist-say" class="ra-say" data-id="${escapeHtml(id)}" type="text" maxlength="500" autocomplete="off" value="${escapeHtml(say)}"
      placeholder="${hint}" aria-label="${hint}, then press Enter" aria-keyshortcuts="Enter" ${busy ? 'readonly' : ''}>`);
  if (busy) {
    return `<div class="reply-assist" data-key="reply-assist-${escapeHtml(id)}">${field}<p class="ra-busy" role="status"><span class="ra-dot" aria-hidden="true"></span>${busy === 'intents' ? 'Finding ways to answer…' : 'Writing…'}</p>${quiet('assist-cancel', id, 'Cancel')}</div>`;
  }
  const says = error || note || (hasText && isFresh ? 'What you say next writes a new text in place of this draft.' : '');
  return `<div class="reply-assist" data-key="reply-assist-${escapeHtml(id)}">
    ${target.id && !intents.length ? quiet('assist-suggest', id, `${iconSvg('sparkle', 13)} Suggest`, 'title="Your agent suggests ways to answer"') : ''}
    ${intents.map((intent, n) => `<button type="button" class="ra-intent" data-action="assist-intent" data-id="${escapeHtml(id)}" data-n="${n}">${escapeHtml(intent)}</button>`).join('')}
    ${field}
    ${hasText ? (isFresh ? quiet('assist-fresh', id, 'Keep this draft') : quiet('assist-fresh', id, 'Start again', 'title="Write a new text, without this draft and what you said before"')) : ''}
    ${hasText ? `<span class="ra-styles" role="group" aria-label="Write it again">${RESTYLES.map(([style, label]) => `<button type="button" class="btn quiet" data-action="assist-style" data-style="${style}" data-id="${escapeHtml(id)}">${label}</button>`).join('')}</span>` : ''}
    ${says ? `<p class="ra-note" role="status">${escapeHtml(says)}</p>` : ''}
  </div>`;
}
