/** A post from Mastodon, Bluesky or X in the reading pane: as a post, not as an article. */
import { renderAge } from '../shared/series.js';
import { socialNetworkLabel, socialNetworkOf } from '../places/feed/socialNetworks.js';
import { escapeHtml, isSafeExternalHref } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { linkOnlyPost, siteName, withoutAddresses } from '../shared/itemType.js';
import { socialOriginMark } from '../shared/origin.js';
import { isGrokX } from '../shared/xPost.js';
import { articleOf, linkOf } from './article.js';
import { openOnNetwork } from './openOnNetwork.js';
import { renderPostActions } from '../places/social/views.js';
import { linkPostWords, renderPostLink, renderPostPictures, renderQuote, renderQuoteRow, withoutLastAddress } from './postParts.js';
import { splitQuoteLine } from '../shared/quoteFallback.js';
import { renderXPost } from './xPost.js';

const MAX_THREAD = 20;
const COUNTS = [['replies', 'reply', 'replies'], ['reposts', 'repost', 'reposts'], ['likes', 'like', 'likes']];

const handleOf = (item) => item.authorHandle || item.extra?.handle || '';
/** A post of one of these networks is drawn as a post in the reader, also when it is only a link. */
export const isNetworkPost = (item) => Boolean(item && socialNetworkOf(item));
/** A quote with no comment has only our own "Quoting …" copy as its text, and the card shows the quote itself. */
const wordsOf = (item) => item.extra?.postText || ((item.post?.quote || item.extra?.quotedUrl) && /^Quoting /.test(item.body || '') ? '' : item.body || '');

function placeOf(item) {
  const network = socialNetworkOf({ ...item, kind: 'social' });
  return { network, host: siteName(item.sourceUrl), mentions: item.post?.mentions };
}

/** The author's own posts before and after this one, as far as they are kept here. */
export function threadOf(items, item) {
  const { id, replyTo } = item.post || {};
  if (!id || item.private) return { before: [], after: [] };
  const own = (items || []).filter((one) => one.post?.id && one.id !== item.id && !one.private && !one.hiddenBy && !one.extra?.warning && handleOf(one) === handleOf(item));
  const before = [];
  const after = [];
  const taken = new Set([id]);
  const next = (list, found) => {
    if (!found || taken.has(found.post.id) || taken.size > MAX_THREAD) return null;
    taken.add(found.post.id);
    list.push(found);
    return found;
  };
  for (let at = replyTo; at;) at = next(before, own.find((one) => one.post.id === at))?.post.replyTo;
  for (let at = id; at;) at = next(after, own.filter((one) => one.post.replyTo === at).sort((a, b) => a.publishedAt - b.publishedAt)[0])?.post.id;
  return { before: before.reverse(), after };
}

function renderHead(item, { avatar, favButton = '', network }) {
  const handle = handleOf(item);
  const author = item.author || item.sourceLabel || '';
  return `<header class="post-from">${avatar}
    <div class="post-who">${author && author !== handle ? `<b class="detail-author" dir="auto">${escapeHtml(author)}</b>` : ''}${handle ? `<bdi>${escapeHtml(handle)}</bdi>` : ''}</div>
    ${favButton}<span class="post-when">${renderAge(item, 'full')}${network ? socialOriginMark(network) : ''}</span></header>`;
}

/** The writer's own picture when the network gave one, otherwise their letters. @param {string} where   Keeps one place's picture apart from another's */
export function postAvatar(item, where) {
  const id = escapeHtml(item.id);
  const face = escapeHtml(item.avatarInitials || '');
  return item.extra?.avatar && !item.private
    ? `<span class="avatar" data-picture="${id}" data-size="small" data-part="avatar" data-key="${where}-avatar-${id}" data-kept aria-hidden="true">${face}</span>`
    : `<span class="avatar tone-${escapeHtml(item.avatarTone)}" aria-hidden="true">${face}</span>`;
}

/** Another post of the same thread. It opens in its own place. */
function renderThreadPost(item) {
  const id = escapeHtml(item.id);
  const avatar = postAvatar(item, 'thread');
  return `<article class="post-card is-thread" aria-label="Part of this thread">
    ${renderHead(item, { avatar })}
    <div class="post-words" dir="auto">${linkPostWords(splitQuoteLine(wordsOf(item)).words, placeOf(item), { paragraphs: true })}</div>
    <button type="button" class="post-open" data-action="select-item" data-id="${id}">Open this post</button>
  </article>`;
}

function renderCounts({ counts } = {}) {
  const shown = COUNTS.filter(([key]) => counts?.[key] > 0);
  return shown.length ? `<p class="post-counts">${shown.map(([key, one, many]) => `<span><b>${counts[key].toLocaleString('en-GB')}</b> ${counts[key] === 1 ? one : many}</span>`).join('')}</p>` : '';
}

/** @param {{ avatar: string, favButton?: string }} parts */
export function renderPostCard(state, item, { avatar, favButton = '' }) {
  if (isGrokX(item)) return `<div class="post-view">${renderXPost(state, item, { surface: 'reader', favButton })}</div>`;
  const where = placeOf(item);
  const { network } = where;
  const label = network ? socialNetworkLabel(network) : '';
  const { repostedBy, warning, discoveryProvider, discoveryQuery, link: shared } = item.extra || {};
  const address = linkOf(item) || (!warning && linkOnlyPost(item)) || (!warning && isSafeExternalHref(shared?.url) ? shared.url : '');
  const link = articleOf(state, item)?.link || item.linkedArticle || {};
  const url = isSafeExternalHref(link.url) ? link.url : address;
  const card = address ? renderPostLink(item, url, { title: withoutAddresses(link.title || shared?.title), site: withoutAddresses(link.site) }) : '';
  const said = splitQuoteLine(wordsOf(item), { isQuote: Boolean(item.post?.quote) });
  const quotedUrl = said.address || item.extra?.quotedUrl;
  const words = withoutLastAddress(said.words, address);
  const quote = item.private ? '' : item.post?.quote ? renderQuote(item.post.quote, { id: item.id, where, inBrowser: true })
    : quotedUrl ? renderQuoteRow(quotedUrl) : '';
  // Stored before the parts of a post were kept: its one picture.
  const id = escapeHtml(item.id);
  const older = !item.post && !card && item.hasPicture && !item.private && !warning
    ? `<div class="post-grid has-1"><span class="post-cell"><span class="post-picture" data-picture="${id}" data-size="large" data-key="picture-${id}" data-kept aria-hidden="true"></span></span></div>` : '';
  const content = `${words ? `<div class="post-words${linkOf(item) ? '' : ' prose'}" dir="auto">${linkPostWords(words, where, { paragraphs: true })}</div>` : ''}
    ${renderPostPictures(item, label || 'the web')}${older}${card}
    ${quote}`;
  const { before, after } = threadOf(state.items, item);
  // The reader's top row has "Open in browser". This one is the way to answer from the person's own server.
  const own = openOnNetwork(state, item);
  return `<div class="post-view${before.length || after.length ? ' is-stacked' : ''}">
    ${before.map(renderThreadPost).join('')}
    <article class="post-card${after.length ? ' has-next' : ''}" aria-label="${label ? `${label} post` : 'Post'}">
      ${repostedBy ? `<p class="post-reposted">${iconSvg('repost', 14)}<span>Reposted by ${escapeHtml(repostedBy)}</span></p>` : ''}
      ${discoveryProvider === 'bluesky' ? `<p class="post-reposted">Found by searching Bluesky for “${escapeHtml(discoveryQuery)}”.</p>` : ''}
      ${renderHead(item, { avatar, favButton, network })}
      ${warning ? `<p class="post-warned">${escapeHtml(warning)}</p><details class="post-warning"><summary>Show this post</summary>${content}</details>` : content}
      ${renderCounts(item.post)}
      ${renderPostActions(state, item, 'reader')}
      ${own ? `<div class="post-actions"><a class="b source-link-pill" data-open-browser href="${escapeHtml(own.url)}" target="_blank" rel="noopener noreferrer">${iconSvg('external', 15)}<span>${own.label}</span></a></div>` : ''}
    </article>
    ${after.map(renderThreadPost).join('')}
  </div>`;
}

/** A picture of a post, as large as the window allows. Left and right go through the others. */
export function openPostPicture(root, item, at) {
  const images = (item?.post?.images || []).map((image, n) => ({ ...image, n })).filter(({ kind }) => kind !== 'video');
  let shown = images.findIndex(({ n }) => n === at);
  if (shown < 0 || item.private) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'post-lightbox';
  dialog.setAttribute('aria-label', 'Picture');
  const draw = () => {
    const { n, alt = '' } = images[shown];
    dialog.innerHTML = `
      <button type="button" class="ib post-lightbox-close" value="close" aria-label="Close" title="Close (Esc)">${iconSvg('close', 20)}</button>
      <span class="post-lightbox-picture" data-picture="${escapeHtml(item.id)}" data-size="large" data-part="post-full-${n}" data-alt="${escapeHtml(alt)}"></span>
      ${alt ? `<p dir="auto">${escapeHtml(alt)}</p>` : ''}
      ${images.length > 1 ? `<div class="post-lightbox-steps"><button type="button" class="ib" value="-1" aria-label="Previous picture">${iconSvg('back', 18)}</button><span>${shown + 1} of ${images.length}</span><button type="button" class="ib" value="1" aria-label="Next picture">${iconSvg('forward', 18)}</button></div>` : ''}`;
  };
  const step = (by) => {
    shown = (shown + by + images.length) % images.length;
    draw();
    dialog.querySelector(`[value="${by}"]`)?.focus();
  };
  dialog.addEventListener('click', ({ target }) => {
    const value = target.closest('button')?.value;
    if (value === '1' || value === '-1') step(Number(value));
    else if (value === 'close' || target === dialog) dialog.close();
  });
  dialog.addEventListener('keydown', (event) => {
    // The page behind it has keys of its own.
    event.stopPropagation();
    if (images.length > 1 && ['ArrowLeft', 'ArrowRight'].includes(event.key)) step(event.key === 'ArrowLeft' ? -1 : 1);
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  draw();
  root.append(dialog);
  dialog.showModal();
}
