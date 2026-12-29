import { X_POST_CONSENT, isGrokX } from '../../../src/shared/xPost.js';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine, decodeEntities, htmlToText, parseAttributes, safeHttpUrl } from '../../text.mjs';
import { handleFromXPostUrl, parseXPostUrl, statusIdOf } from './links.mjs';

/** X's public oEmbed. Its older address, publish.twitter.com, only sends on to this one. */
export const OEMBED = 'https://publish.x.com/oembed';
const OEMBED_HOSTS = new Set(['publish.x.com', 'publish.twitter.com']);
const MAX_BYTES = 256 * 1024;
/** How X's oEmbed is asked, everywhere: one redirect at most, and only from one of its two hosts to the other. */
export const OEMBED_REQUEST = Object.freeze({
  headers: Object.freeze({ Accept: 'application/json' }), maxBytes: MAX_BYTES, httpsOnly: true, maxRedirects: 1,
  isAllowedRedirect: (from, to) => from.protocol === 'https:' && to.protocol === 'https:' && from.host !== to.host
    && OEMBED_HOSTS.has(from.host) && OEMBED_HOSTS.has(to.host) && from.pathname === to.pathname,
});
const UNAVAILABLE = { state: 'unavailable' };

const plainWords = (html) => decodeEntities(html).replace(/\r\n?/g, '\n')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');

/** The addresses behind the words of a post, in order. Mentions and hashtags become links where the post is drawn. */
function linksOf(content) {
  const links = [];
  for (const [, attributes, label] of content.matchAll(/<a\s+([^<>]*)>([^<]*)<\/a\s*>/gi)) {
    const text = plainWords(label);
    const url = safeHttpUrl(parseAttributes(attributes).href);
    if (url && text.trim() && !/^[@#$]/.test(text) && links.length < 20) links.push({ text, url });
  }
  return links;
}

/** The account behind `author_url`, which is X's own statement of whose post it is. */
function handleOfAuthor(address) {
  const url = safeHttpUrl(address);
  const [, handle = ''] = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([a-z0-9_]{1,15})\/?$/i.exec(url || '') || [];
  return handle;
}

/** The exact post from the documented blockquote, as plain text. Its final permalink must identify the requested post. */
export function readOriginal(body, id) {
  if (Buffer.byteLength(body) > MAX_BYTES) return null;
  const { html, author_name: name, author_url: authorUrl } = JSON.parse(body.toString());
  if (typeof html !== 'string') return null;
  const quote = /^\s*<blockquote\b[^>]*>\s*<p\b([^>]*)>([\s\S]*?)<\/p>([\s\S]*?)<\/blockquote>/i.exec(html);
  if (!quote) return null;
  const [, paragraphAttrs, content, tail] = quote;
  // Links in the body become text, with their addresses beside it. Any other unexpected markup yields the Grok fallback.
  const plain = content.replace(/<(?:a\s+[^<>]*|\/a\s*|br\s*\/?)>/gi, (tag) => /^<br/i.test(tag) ? '\n' : '');
  if (plain.includes('<')) return null;
  const credit = /^([^<]*)<a\s+([^>]+)>([^<]+)<\/a>\s*$/i.exec(tail);
  const permalink = credit && parseXPostUrl(parseAttributes(credit[2]).href);
  if (statusIdOf(permalink) !== id) return null;

  const byline = htmlToText(credit[1]).replace(/^—\s*/, '');
  const attribution = /^(.*?)\s*\(@([a-z0-9_]{1,15})\)$/i.exec(byline);
  const handle = handleOfAuthor(authorUrl);
  if (!handle || [handleFromXPostUrl(permalink), attribution?.[2]].some((other) => other && other.toLowerCase() !== handle.toLowerCase())) return null;
  const author = cleanLine(attribution?.[1] || (typeof name === 'string' ? name : '') || byline, 160);
  const text = plainWords(plain);
  const date = cleanLine(htmlToText(credit[3]), 80);
  const lang = parseAttributes(paragraphAttrs).lang;
  if (!text.trim() || text.length > 16_000 || !date) return null;
  return { text, author, handle, date, lang: /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(lang || '') ? lang : '', links: linksOf(content) };
}

export function originalPostRoute({ store, fetchFn }) {
  return {
    method: 'POST',
    path: '/api/x/original',
    door: 'person',
    maxBodyBytes: 1024,
    async handle({ body, door }) {
      if (body?.consent !== X_POST_CONSENT || typeof body.id !== 'string' || !/^src-[a-f0-9]{24}$/.test(body.id)) {
        throw new CounterphaseError('Choose Show the post here to load a post from X.', 'invalid_request');
      }
      const { id } = body;
      const postUrl = () => {
        const item = door.getItem(id);
        if (!isGrokX(item) || store.privacy.isPrivate(id)) return null;
        const status = statusIdOf(item.url);
        if (!status) return null;
        const source = item.sourceId;
        const topic = item.extra.topicId;
        const fromPeople = source === 'social:x:favourites' && item.guid === `x-post-${status}`;
        const fromTopic = typeof topic === 'string' && topic && source === `social:x:topic:${topic}` && item.guid === `x-topic-${topic}-${status}`;
        if (!fromPeople && !fromTopic) return null;
        return parseXPostUrl(item.url);
      };
      const url = postUrl();
      if (!url) return { body: UNAVAILABLE };
      const status = statusIdOf(url);
      const request = new URL(OEMBED);
      request.search = new URLSearchParams({
        url: `https://twitter.com/${handleFromXPostUrl(url) || 'i'}/status/${status}`,
        omit_script: 'true', dnt: 'true', hide_thread: 'true', lang: 'en',
      }).toString();
      try {
        const result = await fetchFn(request.href, { ...OEMBED_REQUEST, timeoutMs: 15_000 });
        if (result.status === 200 && postUrl() === url) {
          const { links: _links, ...post } = readOriginal(result.body, status) || {};
          if (post.text) return { body: { state: 'shown', post } };
        }
      } catch {
        // A timeout, private or deleted post, or unexpected reply leaves the labelled Grok text in place.
      }
      return { body: UNAVAILABLE };
    },
  };
}
