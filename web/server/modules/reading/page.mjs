import { decodeBody } from '../../feed-parser.mjs';
import { assertFetchableUrl, MAX_OPENED_REDIRECTS } from '../../safe-fetch.mjs';
import { safeHttpUrl } from '../../text.mjs';
import { isWallAddress, isWallTitle } from '../../walls.mjs';
import { MIN_WORDS, readArticle } from './article.mjs';

const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const STATES = { 401: 'browser', 402: 'paid', 403: 'refused', 404: 'gone', 410: 'gone', 429: 'refused', 451: 'refused' };
const DEFAULT_AGE = 86400_000;

export const siteOf = (address) => new URL(address).hostname.toLowerCase().replace(/\.$/, '');

export function retryUntil(value, now, otherwise) {
  if (value == null || value === '') return now + otherwise;
  const date = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(date) && date > now ? date : now + otherwise;
}

export function pageCache(headers, now, previous = {}) {
  const control = String(headers['cache-control'] ?? previous.control ?? '');
  const expires = headers.expires ?? previous.expires;
  const maxAge = /(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(control)?.[1];
  const until = /(?:^|,)\s*no-cache\b/i.test(control) ? now
    : maxAge !== undefined ? now + Math.max(0, Number(maxAge) - (Number(headers.age) || 0)) * 1000
      : expires ? Date.parse(expires) : now + DEFAULT_AGE;
  return {
    control, expires, until: Number.isFinite(until) ? until : now,
    noStore: /(?:^|,)\s*no-store\b/i.test(control) || headers.vary?.trim() === '*',
    etag: headers.etag ?? previous.etag,
    modified: headers['last-modified'] ?? previous.modified,
  };
}

/**
 * Use the same guarded fetch and extractor for feed items and explicitly opened links. A link that the person opened
 * (`opened`) may pass a longer chain of trackers, including small pages that only send the reader on.
 * A wall (walls.mjs) is `browser` without `final` or `article`: its address and title are never those of the page.
 */
export async function fetchPage(ctx, address, { title, previous, signal, opened = false } = {}) {
  const headers = { Accept: 'text/html,application/xhtml+xml' };
  try {
    assertFetchableUrl(address);
    // Validators are sent only to the URL that issued them.
    if (previous?.final === address && previous.cache?.etag) headers['If-None-Match'] = previous.cache.etag;
    if (previous?.final === address && previous.cache?.modified) headers['If-Modified-Since'] = previous.cache.modified;
    const answer = await ctx.fetchFn(address, { headers, maxBytes: MAX_PAGE_BYTES, signal, ...(opened ? { maxRedirects: MAX_OPENED_REDIRECTS, followPageRedirects: true } : {}) });
    const final = safeHttpUrl(answer.url) || address;
    const cache = pageCache(answer.headers, ctx.now(), answer.status === 304 ? previous?.cache : undefined);
    const headerText = (value) => (Array.isArray(value) ? value.join(', ') : String(value || ''));
    const blocked = /\b(?:deny|sameorigin|allow-from)\b/i.test(headerText(answer.headers['x-frame-options']))
      || /(?:^|[;,])\s*frame-ancestors(?:\s+(?!\*\s*(?:[;,]|$))|\s*(?:[;,]|$))/i.test(headerText(answer.headers['content-security-policy']));
    const policy = blocked ? { frameBlocked: true } : {};
    if (answer.status === 304 && previous) return { state: 'unchanged', cache, ...policy };
    const info = { final, cache, ...policy };
    const pause = answer.status === 429 || answer.status === 503 ? { pause: retryUntil(answer.headers['retry-after'], ctx.now(), 600_000) } : {};
    if (isWallAddress(final, address)) return { state: 'browser', cache, ...policy, ...pause };
    if (answer.status !== 200) return { ...info, state: STATES[answer.status] || 'failed', ...pause,
      ...(STATES[answer.status] ? {} : { reason: 'response' }) };
    const type = String(answer.headers['content-type'] || 'text/html');
    if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) return { ...info, state: 'short' };
    const charset = /charset/i.test(type) ? '' : /<meta[^>]{0,200}charset\s*=\s*["']?([\w.:-]{2,40})/i.exec(answer.body.subarray(0, 4096).toString('latin1'))?.[1];
    const article = readArticle(decodeBody(answer.body, charset ? `${type}; charset=${charset}` : type), final, { title });
    if (isWallTitle(article.pageTitle) && (article.needsBrowser || article.words < MIN_WORDS)) return { state: 'browser', cache, ...policy };
    return { ...info, article, state: article.isPaid ? 'paid' : article.needsBrowser ? 'browser' : article.words < MIN_WORDS ? 'short' : 'ready' };
  } catch (error) {
    const { code } = error;
    const reached = safeHttpUrl(error?.details?.reached);
    if (reached && code !== 'cancelled' && isWallAddress(reached, address)) return { state: 'browser' };
    return { state: 'failed', reason: ['timeout', 'private_address', 'invalid_url', 'redirects', 'too_large', 'cancelled'].includes(code) ? code : 'unreachable', ...(reached ? { final: reached } : {}) };
  }
}

export function canFrame(address) {
  try {
    const { protocol, hostname, port } = assertFetchableUrl(address);
    return protocol === 'https:' && !port && !/^[\d.:\[\]]+$/.test(hostname);
  } catch {
    return false;
  }
}
