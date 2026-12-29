import { renderAge } from '../shared/series.js';
import { socialOriginMark } from '../shared/origin.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { kindOfTheme, shownTheme } from '../shared/themes.js';
import { identityName, tileClass } from '../shared/identity.js';
import { renderExactWords, renderQuote } from './postParts.js';
import { grokText, isExactX, isGrokX, isValidHandle, parseXPostUrl, statusIdOf, X_ALWAYS_TITLE, X_FRAME_DISCLOSURE, X_POST_DISCLOSURE } from '../shared/xPost.js';
import { initialsOf } from '../shared/initials.js';

const X = { network: 'x' };

export const xPostUrl = (item) => isGrokX(item) ? parseXPostUrl(item.sourceUrl) : null;

export function xOriginalOf(state, item) {
  const load = state.xOriginal;
  return !item.private && load?.id === item.id && load.url === xPostUrl(item) ? load : null;
}

function grokLabel(item) {
  return item.extra?.xHandle || xPostUrl(item) ? 'Grok’s wording' : 'Topic summary by Grok';
}

export function xListCopy(state, item) {
  if (!isGrokX(item)) return null;
  const post = xOriginalOf(state, item)?.post;
  const isExact = isExactX(item);
  const first = isExact ? item.body : grokText(item).split('\n\n', 1)[0];
  const text = post?.text || (grokLabel(item) === 'Grok’s wording' ? first : item.title) || item.title || '';
  const preview = Array.from(text).slice(0, 240).join('');
  // The post's own words need no note.
  return { text: preview.length < text.length ? `${preview}…` : preview, label: isExact ? '' : post ? 'From X' : grokLabel(item) };
}

/** What it answers or quotes, in Grok's words. In the card it has its own frame, so its line leaves the text. */
function contextOf(item) {
  const { xContext: context, xKind } = item.extra || {};
  if (!context?.summary) return null;
  const label = { reply: 'Replying to', repost: 'Original post by' }[xKind] || 'Quoting';
  return { ...context, isReply: xKind === 'reply', line: `${label} ${isValidHandle(context.handle) ? `@${context.handle}` : 'another post'}: ${context.summary}` };
}

/** The post that an exact post answers or quotes, above it: its own words when X gave them, otherwise only whose it is. */
function renderParent(item) {
  const { xContext: context, xKind } = item.extra;
  if (!isValidHandle(context?.handle) || !['reply', 'quote'].includes(xKind)) return '';
  const url = parseXPostUrl(context.url) || '';
  return `<div class="x-post-parent">
    <p class="x-post-parent-label">${xKind === 'reply' ? 'In reply to' : 'Quoting'} <bdi>@${escapeHtml(context.handle)}</bdi></p>
    ${context.isExact && context.summary ? renderQuote({ author: context.author, handle: `@${context.handle}`, text: context.summary, links: context.links, url }, { where: X, openLabel: 'Open this post' }) : ''}
  </div>`;
}

/** X's own page for one post. Without `hide_thread`, so that X draws the conversation when it has one. */
const frameOf = (url, theme) => `https://platform.twitter.com/embed/Tweet.html?${new URLSearchParams({ id: statusIdOf(url), dnt: 'true', theme })}`;

/**
 * X's page draws nothing without its own origin, and its links open new windows. Only this frame may have both: its address
 * is always X's, never this page's origin. It cannot move this page, and `credentialless` keeps the person's X cookies out.
 */
const renderXFrame = (url, { key, id, theme }) => `<iframe title="This post on X" src="${escapeHtml(frameOf(url, theme))}" sandbox="allow-scripts allow-same-origin allow-popups" credentialless referrerpolicy="no-referrer" class="x-post-frame" data-id="${id}" data-key="${key}-${theme}" data-kept></iframe>`;

/** With "Show posts in X's own view" on: only for the item that the person opened, not for one that is shown beside a list. */
const isOpened = (state, item, surface) => surface === 'link'
  || (surface === 'reader' && (state.openedId === item.id || (state.selectedId === item.id && Boolean(state.focus?.isOpen || state.mobileDetailOpen))));
const FRAME_PROBLEMS = { gone: 'This post is no longer on X.', failed: 'X’s own view did not load.' };

export function renderXPost(state, item, options = 'reader') {
  const surface = typeof options === 'string' ? options : options?.surface || 'reader';
  const favButton = typeof options === 'object' ? options?.favButton || '' : '';
  const url = xPostUrl(item);
  const load = xOriginalOf(state, item);
  const isExact = isExactX(item);
  const post = isExact ? null : load?.post;
  const grokHandle = item.extra?.xHandle;
  const handle = post ? post.handle : isValidHandle(grokHandle) ? grokHandle : '';
  const author = post ? post.author : item.author?.replace(/\s+\(@[a-z0-9_]{1,15}\)$/i, '');
  const name = author === `@${handle}` ? '' : author;
  const initials = initialsOf(name, handle) || 'X';
  const canShow = url && state.isServerMode && !state.isReadOnly && !item.private;
  const always = Boolean(state.server?.x?.ownView);
  const problem = state.xFrameProblem?.id === item.id ? FRAME_PROBLEMS[state.xFrameProblem.reason] : '';
  const isFramed = canShow && !problem && load?.state !== 'gone' && (state.xFrame === item.id || (always && isOpened(state, item, surface)));
  const showButton = canShow && !post && !isFramed;
  const date = post?.date ? `<time>${escapeHtml(post.date)}</time>` : renderAge(item, 'full') || escapeHtml(item.timestampLabel || '');
  const id = escapeHtml(item.id);
  const disclosureId = `x-disclosure-${surface}-${id}`;
  const context = post || isExact ? null : contextOf(item);
  const words = post?.text || (isExact ? item.body : grokText(item).split('\n\n').filter((part) => part !== context?.line).join('\n\n'));
  const { lang, links } = post || item.extra?.xExact || {};
  const quote = context ? renderQuote({ handle: isValidHandle(context.handle) ? `@${context.handle}` : '', text: context.summary, url: parseXPostUrl(context.url) || '' }, { label: context.isReply ? 'Replying to' : '' }) : '';
  const loading = load?.state === 'loading';
  const status = problem ? `${problem}${words ? ' This is Counterphase’s copy.' : ''}` : loading ? 'Loading from X…' : { unavailable: 'X couldn’t show this post.', gone: 'This post is no longer on X.' }[load?.state] || '';
  return `
    <section class="post-card x-post" aria-label="X post">
      ${item.extra?.repostedBy ? `<p class="post-reposted x-post-reposted">${iconSvg('repost', 14)}<span>Reposted by ${escapeHtml(item.extra.repostedBy)}</span></p>` : ''}
      ${isExact && !isFramed ? renderParent(item) : ''}
      <header class="x-post-author">
        <span class="avatar medium tone-${escapeHtml(item.avatarTone)} ${tileClass(identityName(item))}" aria-hidden="true">${escapeHtml(initials)}</span>
        <div>
          ${name ? `<strong dir="auto">${escapeHtml(name)}</strong>` : ''}
          <div class="x-post-meta">${handle ? `<bdi>@${escapeHtml(handle)}</bdi>` : ''}${date}</div>
        </div>
        ${favButton}
        ${socialOriginMark('x')}
      </header>
      ${isFramed ? renderXFrame(url, { key: `x-frame-${surface}-${id}`, id, theme: kindOfTheme(shownTheme(state)) || 'light' }) : `${context?.isReply ? quote : ''}
      ${isExact || !words ? '' : `<p class="x-post-credit">${post ? 'From X' : grokLabel(item)}</p>`}
      ${words ? `<div class="x-post-text"${lang ? ` lang="${escapeHtml(lang)}"` : ''} dir="auto">${renderExactWords(words, links, X).replaceAll('<br>', '\n')}</div>` : ''}
      ${context?.isReply ? '' : quote}`}
      ${url ? `<div class="x-post-actions">
        ${showButton ? `<button type="button" class="btn" data-action="${isExact ? 'show-x-frame' : 'show-x-post'}" data-id="${id}" aria-describedby="${disclosureId}"${loading ? ' disabled' : ''}>Show the post here</button>` : ''}
        ${showButton && !always && surface !== 'flow' ? `<button type="button" class="btn" data-action="show-x-always" data-id="${id}" title="${X_ALWAYS_TITLE}">Always show</button>` : ''}
        <a class="btn source-link-pill" data-open-browser href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${iconSvg('external', 15)}<span>Open on X</span></a>
      </div>` : ''}
      ${showButton ? `<p class="x-post-note" id="${disclosureId}">${isExact ? X_FRAME_DISCLOSURE : X_POST_DISCLOSURE}</p>` : ''}
      <div class="x-post-note" role="status">${(!isFramed && status) || (post ? '<span class="sr-only">Original post loaded from X.</span>' : '')}</div>
    </section>`;
}

/** The post behind a link that was opened, in the same card. `answer` is that of `/api/x/post`. */
export function renderLinkedXPost(url, answer, { isFramed = false, frameProblem = '', canAsk = true, view = {} } = {}) {
  const { state, post, at, xKind, xContext } = answer;
  const id = `x-link-${statusIdOf(url)}`;
  const handle = post?.handle || /^https:\/\/x\.com\/(\w+)\/status\//.exec(url)?.[1] || '';
  const item = {
    id, kind: 'social', sourceUrl: url, author: post?.author || (handle ? `@${handle}` : 'A post on X'), body: post?.text || '', avatarTone: 'world',
    publishedAt: at,
    extra: { via: 'grok-x', xHandle: handle, ...(post && { xExact: { lang: post.lang, links: post.links }, xKind, xContext }) },
  };
  return `<div class="post-view">${renderXPost({
    ...view, isServerMode: canAsk, isReadOnly: false, xFrame: isFramed ? id : null, xFrameProblem: frameProblem ? { id, reason: frameProblem } : null, xOriginal: ['gone', 'unavailable'].includes(state) ? { id, url, state } : null,
  }, item, 'link')}</div>`;
}
