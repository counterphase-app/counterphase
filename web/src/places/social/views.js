/** Like, boost or repost, and reply, under a post. Nothing at all without a sign-in to that network. */
import { actionNetwork, BLUESKY_LIMIT, MASTODON_LIMIT, replyLength } from '../../shared/postActions.js';
import { withMic } from '../../shared/dictation/mic.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';

/** Each network's own words. */
export const VERBS = {
  bluesky: { like: { on: 'like', off: 'unlike', label: 'Like', done: 'Liked' }, boost: { on: 'repost', off: 'undo the repost of', label: 'Repost', done: 'Reposted' } },
  mastodon: { like: { on: 'like', off: 'unlike', label: 'Like', done: 'Liked' }, boost: { on: 'boost', off: 'undo the boost of', label: 'Boost', done: 'Boosted' } },
};
const NAMES = { bluesky: 'Bluesky', mastodon: 'Mastodon' };

/** The sign-in that acts on this post, with its network, or null. */
export function accountFor(state, item) {
  const accounts = state.server?.socialActions;
  if (!state.isServerMode || state.isReadOnly || !accounts || item?.kind !== 'social') return null;
  const network = actionNetwork(item);
  return network && accounts[network] ? { ...accounts[network], network } : null;
}

export function doneOf(state, id) {
  const done = state.server?.socialActions?.done?.[id];
  const pressed = state.social?.pressed || {};
  return { liked: pressed[`${id}:like`] ?? Boolean(done?.liked), boosted: pressed[`${id}:boost`] ?? Boolean(done?.boosted) };
}

export const limitOf = (account) => (account.network === 'bluesky' ? BLUESKY_LIMIT : account.maxCharacters || MASTODON_LIMIT);

/** A Mastodon reply names whom it answers, or they hear nothing of it. The person sees it and can take it out. */
export function mentionOf(item, account) {
  if (account.network !== 'mastodon') return '';
  const handle = String(item.extra?.handle || item.authorHandle || '').replace(/^@/, '');
  if (!/^[\w.-]+(?:@[\w.-]+)?$/.test(handle)) return '';
  let host = '';
  try {
    host = new URL(item.sourceUrl).hostname;
  } catch {
    return '';
  }
  return `@${handle.includes('@') ? handle : `${handle}@${host}`} `;
}

/** What the count under the box says, and whether Send can be pressed. */
export function countOf(text, account) {
  const limit = limitOf(account);
  const used = replyLength(text.trim(), account.network, account.urlCharacters);
  return { words: `${used} of ${limit}`, isOver: used > limit, canSend: used > 0 && used <= limit };
}

function renderComposer(state, item, account) {
  const id = escapeHtml(item.id);
  const draft = state.social.drafts[item.id];
  const { words, isOver, canSend } = countOf(draft.text, account);
  const place = account.network === 'mastodon' ? `Posts from your account on ${account.server}.` : `Posts as @${account.handle}.`;
  const field = withMic(`<textarea id="social-reply-text" data-id="${id}" data-draft="social-${id}" rows="3" dir="auto" aria-label="Your reply" aria-describedby="social-reply-about" placeholder="Write a reply"${draft.isSending ? ' readonly' : ''}>${escapeHtml(draft.text)}</textarea>`, { ai: false });
  return `<div class="social-composer" data-key="social-composer-${id}">
    ${field}
    <p class="social-about" id="social-reply-about">${escapeHtml(place)}</p>
    ${draft.problem ? `<p class="social-note is-problem" role="alert">${escapeHtml(draft.problem)}</p>` : ''}
    <div class="social-foot">
      <span class="social-count${isOver ? ' is-over' : ''}">${escapeHtml(words)}</span>
      <button type="button" class="text-btn" data-action="social-reply-cancel" data-id="${id}">Cancel</button>
      <button type="button" class="primary-pill compact" data-action="social-reply-send" data-id="${id}"${draft.isSending || !canSend ? ' disabled' : ''}>${draft.isSending ? 'Sending…' : 'Send'}</button>
    </div>
  </div>`;
}

/** @param {any} state @param {any} item @param {'card' | 'reader' | 'flow'} where   The same post can stand in two places at once */
export function renderPostActions(state, item, where) {
  const account = accountFor(state, item);
  if (!account) return '';
  const id = escapeHtml(item.id);
  const done = doneOf(state, item.id);
  const isOpen = state.social.open?.id === item.id && state.social.open.where === where && Boolean(state.social.drafts[item.id]);
  const toggle = (kind, icon, isOn) => {
    const verb = VERBS[account.network][kind];
    return `<button type="button" class="social-act is-${kind}" data-action="social-${kind}" data-id="${id}" aria-pressed="${isOn}">${iconSvg(icon, 16)}<span>${isOn ? verb.done : verb.label}</span></button>`;
  };
  const note = state.social.notes[item.id];
  return `<div class="social-acts" data-key="social-${where}-${id}" data-where="${where}">
    <div class="social-row" role="group" aria-label="Act on this post with your ${NAMES[account.network]} account">
      ${toggle('like', done.liked ? 'heartFill' : 'heart', done.liked)}
      ${toggle('boost', 'repost', done.boosted)}
      <button type="button" class="social-act" data-action="social-reply" data-id="${id}" aria-expanded="${isOpen}">${iconSvg('reply', 16)}<span>Reply</span></button>
    </div>
    ${note ? `<p class="social-note" role="status">${escapeHtml(note)}</p>` : ''}
    ${isOpen ? renderComposer(state, item, account) : ''}
  </div>`;
}
