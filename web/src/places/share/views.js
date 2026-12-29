/** The Share sheet: mail, the networks the person is signed in to, the link itself, and a new post. */
import { withMic } from '../../shared/dictation/mic.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { siteName } from '../../shared/itemType.js';
import { shareOf } from '../../shared/share.js';
import { countOf } from '../social/views.js';

export const NAMES = { bluesky: 'Bluesky', mastodon: 'Mastodon' };

/** What can be shared of this item here, or null. */
export const canShare = (state, item) => (state.isServerMode && !state.isReadOnly ? shareOf(item) : null);

/** The sign-in that posts to this network, or null: the same one as for like, boost and reply. */
export function accountOf(state, network) {
  const account = state.server?.socialActions?.[network];
  return Object.hasOwn(NAMES, network) && account && !account.expired ? { ...account, network } : null;
}

export const canShareByMail = (state) => Boolean(state.mail?.isOn && state.server?.mail?.list?.length);

const choice = (action, icon, label, note = '', more = '') => `<button type="button" class="share-choice" data-action="${action}"${more}>${iconSvg(icon, 18)}<b>${label}</b>${note ? `<span>${escapeHtml(note)}</span>` : ''}</button>`;

function renderChoices(state) {
  const posts = Object.keys(NAMES).flatMap((network) => {
    const account = accountOf(state, network);
    return account ? [choice('share-compose', 'social', NAMES[network], network === 'bluesky' ? `@${account.handle}` : account.server, ` data-network="${network}"`)] : [];
  });
  const hasSystem = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  return `
    <div class="share-list">
      ${canShareByMail(state) ? choice('share-mail', 'mail', 'Mail') : ''}
      ${posts.join('')}
      ${choice('share-copy', 'link', 'Copy link')}
      ${hasSystem ? choice('share-system', 'share', 'More…') : ''}
    </div>
    ${posts.length || !state.server?.socialActions ? '' : `<p class="share-hint">To post to Bluesky or Mastodon, sign in under Settings, Bluesky and Mastodon. <button type="button" class="text-btn" data-action="share-connect">Open Settings</button></p>`}`;
}

function renderComposer(state, open, account) {
  const draft = state.share.drafts[`${open.network}:${open.id}`];
  const { words, isOver, canSend } = countOf(draft.text, account);
  const place = open.network === 'mastodon' ? `Posts from your account on ${account.server}.` : `Posts as @${account.handle}.`;
  // A textarea drops a line break that opens it, so one is given for it to drop.
  const field = withMic(`<textarea id="share-post-text" rows="6" dir="auto" aria-label="Your post" aria-describedby="share-about"${draft.isSending ? ' readonly' : ''}>\n${escapeHtml(draft.text)}</textarea>`, { ai: false });
  const card = open.network === 'bluesky' && open.title
    ? `<p class="share-card">${iconSvg('link', 15)}<span>With a link card: <b>${escapeHtml(open.title)}</b> · ${escapeHtml(siteName(open.url))}</span></p>` : '';
  return `
    <div class="social-composer share-composer">
      ${field}
      <p class="social-about" id="share-about">${escapeHtml(place)}</p>
      ${card}
      ${draft.problem ? `<p class="social-note is-problem" role="alert">${escapeHtml(draft.problem)}</p>` : ''}
      <div class="social-foot">
        <span class="social-count${isOver ? ' is-over' : ''}">${escapeHtml(words)}</span>
        <button type="button" class="text-btn" data-action="share-back">Back</button>
        <button type="button" class="primary-pill compact" data-action="share-send"${draft.isSending || !canSend ? ' disabled' : ''}>${draft.isSending ? 'Posting…' : 'Post'}</button>
      </div>
      <p class="share-hint">Counterphase can’t undo a post. You can delete it on ${NAMES[open.network]}.</p>
    </div>`;
}

function renderPosted({ network, posted }) {
  return `
    <p class="share-done" role="status">Your post is on ${NAMES[network]}.</p>
    <div class="social-foot">
      ${isWebAddress(posted.url) ? `<a class="text-btn" data-share-focus href="${escapeHtml(posted.url)}" target="_blank" rel="noopener noreferrer">View post</a>` : ''}
      <button type="button" class="primary-pill compact" data-action="share-close">Done</button>
    </div>`;
}

const isWebAddress = (url) => /^https:\/\//.test(url || '');

export function renderShare(state) {
  const open = state.share?.open;
  if (!open) return '';
  const account = open.network ? accountOf(state, open.network) : null;
  const isPosted = Boolean(open.posted);
  // A sign-in that ended while the composer was open leaves the choice.
  const isWriting = !isPosted && Boolean(account && state.share.drafts[`${open.network}:${open.id}`]);
  const heading = isPosted ? `Posted to ${NAMES[open.network]}` : isWriting ? `Share to ${NAMES[open.network]}` : 'Share';
  return `<div class="modal-backdrop share-backdrop" data-action="share-close">
    <div class="dialog share-dialog" role="dialog" aria-modal="true" aria-labelledby="share-heading">
      <header class="share-head">
        <h2 id="share-heading">${heading}</h2>
        <button type="button" class="icon-btn" data-action="share-close" aria-label="Close">${iconSvg('close', 16)}</button>
      </header>
      ${isWriting || isPosted ? '' : `<p class="share-item"><b>${escapeHtml(open.title || siteName(open.url))}</b><span>${escapeHtml(siteName(open.url))}</span></p>`}
      ${isPosted ? renderPosted(open) : isWriting ? renderComposer(state, open, account) : renderChoices(state)}
    </div>
  </div>`;
}
