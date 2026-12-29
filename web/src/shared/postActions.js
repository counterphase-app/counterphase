/**
 * Liking, boosting and replying to a post of Bluesky or Mastodon. What the page and the server have to agree on:
 * which posts can be answered, and how long a reply is in each network's own way of counting.
 */
import { socialNetworkOf } from '../places/feed/socialNetworks.js';

export const BLUESKY_LIMIT = 300;
export const MASTODON_LIMIT = 500;
/** Mastodon counts every address as this long, whatever its length. */
export const MASTODON_URL_LENGTH = 23;

const BLUESKY_POST_RE = /^https:\/\/bsky\.app\/profile\/((?:did:[a-z]+:[\w.:-]{1,100})|(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*)\/post\/([\w.~-]{1,60})\/?$/i;

/** Who wrote a Bluesky post and which one it is, from its address. @returns {{ actor: string, key: string } | null} */
export function blueskyPostOf(address) {
  const match = BLUESKY_POST_RE.exec(String(address || ''));
  return match ? { actor: match[1], key: match[2] } : null;
}

const isWebPost = (address) => {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.') && url.pathname.length > 1;
  } catch {
    return false;
  }
};

/** The network on which this post can be liked, boosted and answered, or null. @param {any} item as the page or the store has it */
export function actionNetwork(item) {
  if (!item) return null;
  const address = item.sourceUrl || item.url || '';
  const network = socialNetworkOf({ ...item, kind: 'social', sourceUrl: address });
  if (network === 'bluesky') return blueskyPostOf(address) ? network : null;
  return network === 'mastodon' && isWebPost(address) ? network : null;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const ADDRESS_RE = /https?:\/\/[^\s]+/g;
const REMOTE_MENTION_RE = /(^|[^/\w])@(\w+(?:[\w.-]*\w)?)@[\p{L}\p{N}.-]+[\p{L}\p{N}]/gu;

/**
 * Bluesky counts what a person sees as one character. Mastodon counts code points, every address as 23, and of
 * `@name@example.social` only `@name`.
 */
export function replyLength(text, network, urlLength = MASTODON_URL_LENGTH) {
  if (network === 'bluesky') return [...graphemes.segment(text)].length;
  return [...text.replace(ADDRESS_RE, 'x'.repeat(urlLength)).replace(REMOTE_MENTION_RE, '$1@$2')].length;
}
