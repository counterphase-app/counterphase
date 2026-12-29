import { renderReaderProse } from '../design/feed.js';
/** The whole text of an article. It comes from the server as data, and only here it becomes HTML of Counterphase. */
import { displayUrlHost, escapeHtml, isSafeExternalHref } from '../shared/html.js';
import { addressesIn, itemType, linkedAddress, siteName, withoutAddresses } from '../shared/itemType.js';
import { renderLinkedText } from '../player/views.js';
import { iconSvg } from '../shared/icons.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { repeatsTitle } from '../shared/sameTitle.js';
import { readingLength } from './length.js';
import { renderMissingSlot } from './missingPictures.js';

export { publisherFrame } from './frame.js';


/** What happened, when there is no whole text to show. One line each. */
const NEWS = {
  loading: 'Fetching the whole article…',
  preview: 'The site gave only a preview.',
  paid: 'This article is for subscribers. Open it in your browser.',
  refused: 'This site declined the request.',
  gone: 'The article is no longer on the site.',
  short: 'The whole article could not be read here. Here is what came with the feed.',
  browser: 'This site only opens in your browser.',
};
const WHY = {
  timeout: 'The site took too long to answer.',
  private_address: 'Counterphase doesn’t open addresses on a private network.',
  invalid_url: 'The web address could not be opened.',
  redirects: 'The site sent the reader to too many addresses.',
  too_large: 'The page was too large to read here.',
  storage: 'The article could not be saved on this computer.',
  response: 'The site returned an error.',
  unreachable: 'The site could not be reached.',
  offline: 'The article is unavailable offline.',
};
/** `source` is what the person knows the site as, where that is known. */
export const articleReason = ({ state, reason }, source = '') => (state === 'browser' && source ? `${source} only opens in your browser.` : NEWS[state]) || (state === 'failed' ? WHY[reason] || 'The article could not be fetched.' : '');

const drawn = new WeakMap();

export const isArticle = (item) => item?.kind === 'reading' && itemType(item) === 'article' && !item.private && !item.localLabel?.localOnly && isSafeExternalHref(item.sourceUrl);
/** The name of an item's publisher, for a sentence about its site. */
export const publisherOf = (item) => String(item?.sourceLabel || '').replace(/ \(via Google News\)$/iu, '').trim();
/** The article that a post links to. Never of a private item. */
export const linkOf = (item) => (item && !item.private && !item.localLabel?.localOnly ? linkedAddress(item) : '');
/** Whether the server can fetch a whole text for it: an article, or the article that a post shares. */
export const canFetch = (item) => isArticle(item) || Boolean(linkOf(item));
export const articleOf = (state, item) => (canFetch(item) && state.articles[item.id]) || null;
export const isWholeArticle = (state, item) => articleOf(state, item)?.state === 'ready';

export function canBrowse(state, item) {
  if (!state.isServerMode || !state.getsArticles || state.isReadOnly || state.openedId !== item.id || !isArticle(item)) return false;
  const { protocol, hostname, port } = new URL(item.sourceUrl);
  return protocol === 'https:' && !port && hostname.includes('.') && !/(?:^|\.)(?:localhost|local|internal|home|lan|\d+)\.?$|:/i.test(hostname);
}

/**
 * Whether the article reader offers Focus: there is text to read, or it can be fetched. Never a video or an episode. A
 * post offers it once the whole article that it shares is here.
 */
export function offersFocus(state, item) {
  if (!item || state.isReadOnly || !['reading', 'social'].includes(item.kind)) return false;
  const type = itemType(item);
  if (type === 'video' || type === 'podcast') return false;
  if (item.kind === 'social' || type === 'post') return isWholeArticle(state, item);
  const article = articleOf(state, item);
  return Boolean(item.body?.trim()) || article?.state === 'ready' || (canFetch(item) && (!article || article.state === 'loading'));
}

/** The button for it, in the top row of the reader. `cls`: the look of that row. */
export function focusButton(state, item, cls) {
  if (!offersFocus(state, item)) return '';
  const key = escapeHtml(shortcutLabelOf(state.shortcuts, 'readingView'));
  return `<button type="button" class="${cls}" data-action="open-focus" data-id="${escapeHtml(item.id)}" data-toolbar-icon="focus" data-toolbar-key="${key}" data-toolbar-priority="88" title="Read only the text (${key})">${iconSvg('focus', cls === 'btn' ? 16 : 17)}${cls === 'btn' ? '<span>Focus</span>' : 'Focus'}</button>`;
}

/** @param {{ text: string, link?: string, b?: true, i?: true, c?: true }} run */
function renderRun(run) {
  let html = escapeHtml(run.text).replaceAll('\n', '<br>');
  if (run.c) html = `<code>${html}</code>`;
  if (run.i) html = `<em>${html}</em>`;
  if (run.b) html = `<strong>${html}</strong>`;
  if (run.link && isSafeExternalHref(run.link)) {
    const address = addressesIn(run.text)[0];
    const label = address && !withoutAddresses(run.text) ? escapeHtml(siteName(address)) : html;
    return `<a href="${escapeHtml(run.link)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  }
  return addressesIn(run.text).length && !run.c ? renderLinkedText(run.text, { paragraphs: false }) : html;
}
const renderRuns = (runs) => runs.map(renderRun).join('');

function renderBlock(block, n, id, destination, url) {
  const at = `data-block="${n}"`;
  switch (block.type) {
    case 'h2': return `<h2 ${at} dir="auto">${renderRuns(block.runs)}</h2>`;
    case 'h3': return `<h3 ${at} dir="auto">${renderRuns(block.runs)}</h3>`;
    case 'quote': return `<blockquote ${at}>${block.parts.map((part) => `<p dir="auto">${renderRuns(part)}</p>`).join('')}</blockquote>`;
    case 'code': return `<pre ${at} tabindex="0"><code>${escapeHtml(block.text)}</code></pre>`;
    case 'list': {
      const tag = block.isOrdered ? 'ol' : 'ul';
      return `<${tag} ${at}>${block.items.map((item) => `<li dir="auto">${renderRuns(item)}</li>`).join('')}</${tag}>`;
    }
    case 'picture': {
      if (block.duplicate) return '';
      const part = escapeHtml(block.n);
      const image = destination ? `data-destination-part="${part}"` : `data-picture="${id}" data-size="large" data-part="${part}" data-key="part-${id}-${part}" data-kept`;
      // The page's own proportions, so that the text does not move when the picture comes.
      const ratio = block.ratio > 0 ? ` style="--picture-ratio: ${Number(block.ratio)}"` : '';
      return `<figure ${at}><span class="article-picture" ${image} data-alt="${escapeHtml(block.alt)}"${ratio}></span>${renderMissingSlot(`${id}-${part}`, url)}${block.caption ? `<figcaption dir="auto">${escapeHtml(block.caption)}</figcaption>` : ''}</figure>`;
    }
    default: return `<p ${at} dir="auto">${renderRuns(block.runs)}</p>`;
  }
}

/** Where the opening of the text says the title again as its first heading, or -1. Like a second lead picture, it is not drawn. */
function repeatedTitleAt(blocks, title) {
  const at = title ? blocks.findIndex(({ type }) => type === 'h2' || type === 'h3') : -1;
  const isOpening = blocks.slice(0, Math.max(at, 0)).filter(({ type }) => type !== 'picture').length <= 1;
  return at >= 0 && isOpening && repeatsTitle(blocks[at].runs.map(({ text }) => text).join(''), title) ? at : -1;
}

/** Keep extracted figures in document order so their captions and highlight offsets survive. `title`: what the page shows above. `url`: for the browser. */
export function renderBlocks(article, item, { destination = false, title = '', url = article.link?.url || item.sourceUrl || '' } = {}) {
  const known = drawn.get(article);
  if (known?.id === item.id && known.destination === destination && known.title === title && known.url === url) return known.html;
  const id = escapeHtml(item.id);
  const repeated = repeatedTitleAt(article.blocks, title);
  const html = article.blocks.map((block, n) => (n === repeated ? '' : renderBlock(block, n, id, destination, url))).join('');
  drawn.set(article, { id: item.id, html, destination, title, url });
  return html;
}

/** Length, where the text comes from, and how it looks. */
function renderLine(state, item) {
  const isWhole = isWholeArticle(state, item);
  const length = readingLength(item);
  const host = displayUrlHost(item.sourceUrl).replace(/^www\./, '');
  const wait = articleOf(state, item)?.state === 'loading' ? NEWS.loading : '';
  return `
    <div class="article-line">
      <span role="status">${escapeHtml(wait || [length, isWhole && `from ${host}`].filter(Boolean).join(' · '))}</span>
      <span class="article-tools">
        <button type="button" class="btn text-look" data-action="open-text-look" aria-haspopup="dialog" title="Size, letters and lines">${iconSvg('text', 16)}<span>Text</span></button>
      </span>
    </div>`;
}

export function renderArticleNews(state, item) {
  const answer = articleOf(state, item) || {};
  const message = articleReason(answer, publisherOf(item));
  if (!message) return '';
  if (answer.state === 'loading') return `<p class="linked-line" role="status">${escapeHtml(message)}</p>`;
  return `
    <aside class="article-news" aria-label="About this article">
      <p role="status">${escapeHtml(message)}</p>
      <div>
        ${canBrowse(state, item) && !answer.frameBlocked && !['browser', 'paid'].includes(answer.state) ? `<a class="btn" data-link-original href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Website</a>` : ''}
        <a class="btn" data-open-browser href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open in browser</a>
        ${answer.state === 'failed' ? `<button type="button" class="btn" data-action="retry-article" data-id="${escapeHtml(item.id)}">Try again</button>` : ''}
      </div>
    </aside>`;
}

export function renderArticleText(state, item, { designed = false } = {}) {
  const article = articleOf(state, item);
  if (article?.state === 'ready' && article.blocks?.length) {
    const content = renderBlocks(article, item, { title: item.title });
    const attributes = ` data-article="${escapeHtml(item.id)}"`;
    return designed ? renderReaderProse({ content, className: 'article-text is-whole', attributes })
      : `<div class="prose article-text is-whole"${attributes}>${content}</div>`;
  }
  if (article?.state === 'preview' && article.blocks?.length) {
    const content = renderBlocks(article, item, { title: item.title });
    return designed ? renderReaderProse({ content, className: 'article-text' }) : `<div class="prose article-text">${content}</div>`;
  }
  // A bare address in the feed's text becomes a link with the site's name.
  const body = item.body?.trim() ? renderLinkedText(item.body).replaceAll('<p>', '<p dir="auto">')
    : ['loading', 'paid', 'browser'].includes(article?.state) ? '' : '<p class="article-body-empty">No article text available.</p>';
  return (designed ? renderReaderProse({ content: body, className: 'article-text' })
    : `<div class="prose article-text">${body}</div>`) + renderGetArticle(state, item);
}

/** With "Get the full article" switched off, only this asks the site for it. */
function renderGetArticle(state, item) {
  if (!state.isServerMode || state.isReadOnly || state.getsArticles !== false || !isArticle(item) || articleOf(state, item)) return '';
  return `<div class="linked-actions"><button type="button" class="btn" data-action="get-article" data-id="${escapeHtml(item.id)}">Get the full article</button></div>`;
}

export function renderArticle(state, item) {
  const points = item.keyPoints?.length
    ? `<section class="key-points" aria-labelledby="key-points"><h2 id="key-points">In short</h2><ul>${item.keyPoints.map((point) => `<li>${escapeHtml(point)}</li>`).join('')}</ul></section>`
    : '';
  return `
    <div class="detail-body">
      ${points}
      ${isArticle(item) ? renderLine(state, item) : ''}
      ${renderArticleText(state, item)}
      ${articleOf(state, item)?.state === 'loading' && isArticle(item) ? '' : renderArticleNews(state, item)}
    </div>`;
}

/** The words of a post, its addresses as links with the site's name. */
export function renderPostWords(item) {
  const text = item.extra?.postText || item.body || '';
  return `<div class="post-words big2">${renderLinkedText(text).replaceAll('<p>', '<p dir="auto">')}</div>`;
}

/**
 * Below a post that shares an article: that article under its own headline and source, as whole text when the server
 * could fetch it, otherwise one line about why, and the way to the original.
 */
export function renderLinkedArticle(state, item, { hasCard = false } = {}) {
  const address = linkOf(item);
  if (!address) return '';
  const article = articleOf(state, item);
  const link = article?.link || item.linkedArticle || {};
  const url = isSafeExternalHref(link.url) ? link.url : address;
  const site = withoutAddresses(link.site) || siteName(url);
  const title = withoutAddresses(link.title || item.extra?.link?.title);
  const now = article?.state;
  const isWhole = now === 'ready' && article.blocks?.length;
  const line = isWhole ? readingLength({ ...item, readMinutes: article.minutes }) : now === 'short' ? 'The whole article could not be read here.' : articleReason(article || {});
  const open = `<a class="btn" ${now ? 'data-open-browser ' : ''}href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${now ? 'Open in browser' : 'Open linked article'}</a>`;
  const retry = now === 'failed' ? `<button type="button" class="btn" data-action="retry-article" data-id="${escapeHtml(item.id)}">Try again</button>` : '';
  const text = isWhole ? renderReaderProse({ content: renderBlocks(article, item, { title: hasCard ? '' : title }), className: 'article-text is-whole', attributes: ` data-article="${escapeHtml(item.id)}"` }) : '';
  // The card in the post already names the article and opens it. A post does not say that a site wants a browser.
  if (hasCard && !text && (!line || now === 'browser')) return '';
  return `
    <section class="linked-article" aria-label="Linked article">
      ${hasCard ? '' : `<p class="linked-source">${iconSvg('reading', 15)}<b dir="auto">${escapeHtml(site)}</b></p>`}
      ${title && !hasCard ? `<h2 class="linked-title" dir="auto">${escapeHtml(title)}</h2>` : ''}
      ${line ? `<p class="linked-line" role="status">${escapeHtml(line)}</p>` : ''}
      ${text}
      ${isWhole || now === 'loading' ? '' : `<div class="linked-actions">${open}${retry}</div>`}
    </section>`;
}
