/** The parts that every social post is made of, whatever network it is from. Everything is escaped here. */
import { escapeHtml, isSafeExternalHref } from '../shared/html.js';
import { addressesIn, siteName } from '../shared/itemType.js';
import { splitQuoteLine, writerOfAddress } from '../shared/quoteFallback.js';
import { iconSvg } from '../shared/icons.js';
import { renderLinkedText } from '../player/views.js';

const TAG_RE = /(?<![\p{L}\p{N}_@#/.&])(?:@[\p{L}\p{N}_][\p{L}\p{N}_.-]*(?:@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)?|#[\p{L}\p{N}_]*[\p{L}_][\p{L}\p{N}_]*)/gu;

const outside = (url, html, name, more = '') => `<a class="${name}"${more} href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${html}</a>`;

/** A quoted post of which only the address is known. */
export function renderQuoteRow(address) {
  const who = writerOfAddress(address).filter(Boolean).map((word) => `<bdi>${escapeHtml(word)}</bdi>`).join('');
  return outside(address, `<b>Quoted post</b><span>${who}</span>${iconSvg('external', 14)}`, 'post-quote-row', ' data-open-browser');
}

/** Where a mention or hashtag leads on its own network, or '' when that is not certain. */
function tagAddress(tag, { network, host = '', mentions = [] }) {
  const name = tag.slice(1);
  if (tag[0] === '#') {
    const path = encodeURIComponent(name);
    return { x: `https://x.com/hashtag/${path}`, bluesky: `https://bsky.app/hashtag/${path}` }[network] || (network === 'mastodon' && host ? `https://${host}/tags/${path}` : '');
  }
  if (network === 'x') return /^\w{1,15}$/.test(name) ? `https://x.com/${name}` : '';
  if (network === 'bluesky') return /^[\w-]+(?:\.[\w-]+)+$/.test(name) ? `https://bsky.app/profile/${name}` : '';
  if (network !== 'mastodon') return '';
  const [user, server] = name.split('@');
  const known = mentions.find((one) => one.name.toLowerCase() === user.toLowerCase())?.url;
  return isSafeExternalHref(known) ? known : server ? `https://${server}/@${encodeURIComponent(user)}` : '';
}

function linkTags(text, where) {
  let html = '';
  let end = 0;
  for (const match of text.matchAll(TAG_RE)) {
    // A full stop after a name belongs to the sentence.
    const tag = match[0].replace(/[.-]+$/, '');
    const url = tagAddress(tag, where);
    if (!url) continue;
    html += escapeHtml(text.slice(end, match.index)) + outside(url, escapeHtml(tag), 'post-tag');
    end = match.index + tag.length;
  }
  return html + escapeHtml(text.slice(end));
}

/** The words of a post, with its addresses, mentions and hashtags as links. */
export const linkPostWords = (text, where, { paragraphs = false } = {}) => renderLinkedText(text, { paragraphs, words: (part) => linkTags(part, where) });

/** The same, where the network said which words are links and where they lead. */
export function renderExactWords(text, links = [], where = {}) {
  let html = '';
  let end = 0;
  for (const { text: label, url } of links) {
    const at = label ? text.indexOf(label, end) : -1;
    if (at < 0 || !isSafeExternalHref(url)) continue;
    html += linkPostWords(text.slice(end, at), where) + outside(url, escapeHtml(label), 'post-address');
    end = at + label.length;
  }
  return html + linkPostWords(text.slice(end), where);
}

/** The text without the address at its end that the card below it already shows. */
export function withoutLastAddress(text, address) {
  const trimmed = String(text || '').trimEnd();
  const last = trimmed.search(/https?:\/\/\S+$/i);
  return address && last >= 0 && addressesIn(trimmed.slice(last))[0] === address ? trimmed.slice(0, last).trimEnd() : trimmed;
}

const picture = (id, part, name) => `<span class="${name}" data-picture="${id}" data-size="large" data-part="${part}" data-key="${part}-${id}" data-kept aria-hidden="true"></span>`;

/** One to four pictures. A picture opens larger; a video opens on its network. */
export function renderPostPictures(item, network) {
  const images = item.post?.images || [];
  if (!images.length || item.private) return '';
  const id = escapeHtml(item.id);
  const cells = images.map(({ kind, alt }, at) => {
    const label = escapeHtml(alt || (kind === 'video' ? 'Video' : 'Picture'));
    const content = picture(id, `post-image-${at}`, 'post-picture');
    return kind === 'video' && isSafeExternalHref(item.sourceUrl)
      ? `<a class="post-cell is-video" data-open-browser href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${label}. Play on ${escapeHtml(network)}">${content}</a>`
      : `<button type="button" class="post-cell" data-action="open-post-picture" data-id="${id}" data-at="${at}" aria-label="${label}. Open larger">${content}</button>`;
  });
  return `<div class="post-grid has-${images.length}">${cells.join('')}</div>`;
}

/** A shared page as a card: its picture, title and site. */
export function renderPostLink(item, url, { title = '', site = '' } = {}) {
  if (!isSafeExternalHref(url)) return '';
  const id = escapeHtml(item.id);
  const part = item.post?.hasLinkPicture ? ' data-part="post-link"' : '';
  // Without pictures of its own, the picture of a post is the one of the page it shares.
  const hasPicture = !item.private && (part || (item.hasPicture && (item.pictureIsLinked || !item.post?.images)));
  return `<a class="post-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
    ${hasPicture ? `<span class="post-link-picture" data-picture="${id}" data-size="large"${part} data-key="post-link-${id}" data-kept aria-hidden="true"></span>` : ''}
    <span class="post-link-words"><b class="linked-title" dir="auto">${escapeHtml(title || siteName(url))}</b>${title || site ? `<small class="linked-source">${escapeHtml(site || siteName(url))}</small>` : ''}</span></a>`;
}

/** Another post inside this one. */
/** `inBrowser`: the link leaves Counterphase, as every way to a post on its own network should. */
export function renderQuote({ author = '', handle = '', text = '', url = '', links, hasAvatar, hasPicture }, { id = '', label = '', where = {}, openLabel = 'Open quoted post', inBrowser = false } = {}) {
  const quoted = splitQuoteLine(text);
  const key = escapeHtml(id);
  const who = [author && author !== handle ? `<b dir="auto">${escapeHtml(author)}</b>` : '', handle ? `<bdi>${escapeHtml(handle)}</bdi>` : ''].filter(Boolean).join('');
  return `<blockquote class="post-quote">
    <div class="post-quote-from">${label ? `<span>${escapeHtml(label)}</span>` : ''}${id && hasAvatar ? picture(key, 'post-quote-avatar', 'post-quote-avatar') : ''}${who || '<b>Another post</b>'}</div>
    ${quoted.words ? `<div class="post-quote-text" dir="auto">${renderExactWords(quoted.words, links, where)}</div>` : ''}
    ${quoted.address ? renderQuoteRow(quoted.address) : ''}
    ${id && hasPicture ? picture(key, 'post-quote', 'post-picture') : ''}
    ${isSafeExternalHref(url) ? outside(url, openLabel, 'post-quote-open', inBrowser ? ' data-open-browser' : '') : ''}
  </blockquote>`;
}
