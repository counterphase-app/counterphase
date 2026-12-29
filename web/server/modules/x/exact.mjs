/**
 * The exact words of a post, from X's own public oEmbed (no key, no account, no cookies), by the post's link.
 * It confirms that the post exists and whose it is, so that a paraphrase by Grok never has to stand in for it.
 * Every request goes through the guarded fetch: at most four at a time, one try each, and none for 15 minutes after X
 * asked for a pause.
 */
import { clip, cleanLine } from '../../text.mjs';
import { OEMBED, OEMBED_REQUEST, readOriginal } from './original.mjs';
import { handleFromXPostUrl, parseXPostUrl, statusIdOf } from './links.mjs';

const MAX_AT_ONCE = 4;
const MAX_KNOWN = 500;
export const PAUSE_MS = 15 * 60_000;

const sameHandle = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();

/** The accounts that a post begins with: X puts the ones that a reply answers there. */
export function leadingMentions(text) {
  const start = /^(?:@\w{1,15}\s+)+/.exec(`${text} `)?.[0] || '';
  return start.match(/\w+/g) || [];
}

/**
 * @typedef {{ text: string, author: string, handle: string, date: string, lang: string, links: { text: string, url: string }[] }} ExactPost
 * @typedef {{ state: 'shown', post: ExactPost } | { state: 'gone' | 'paused' | 'failed' }} Answer
 */

/** @param {{ fetchFn: typeof import('../../safe-fetch.mjs').safeFetch, now: () => number }} options */
export function createExactPosts({ fetchFn, now }) {
  /** What X answered, by the number of the post. A post never changes its number. @type {Map<string, Promise<Answer>>} */
  const known = new Map();
  const waiting = [];
  let busy = 0;
  let pausedUntil = 0;

  const isPaused = () => now() < pausedUntil;

  async function inTurn(work) {
    if (busy >= MAX_AT_ONCE) await new Promise((resolve) => waiting.push(resolve));
    else busy += 1;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy -= 1;
    }
  }

  /** @returns {Promise<Answer>} */
  async function ask(url, id, signal) {
    if (isPaused()) return { state: 'paused' };
    if (signal?.aborted) return { state: 'failed' };
    const request = new URL(OEMBED);
    request.search = new URLSearchParams({
      url: `https://twitter.com/${handleFromXPostUrl(url) || 'i'}/status/${id}`, omit_script: '1', dnt: '1',
    }).toString();
    try {
      const { status, body } = await fetchFn(request.href, { ...OEMBED_REQUEST, timeoutMs: 10_000, ...(signal ? { signal } : {}) });
      if (status === 429) {
        pausedUntil = now() + PAUSE_MS;
        return { state: 'paused' };
      }
      if (status === 404 || status === 410) return { state: 'gone' };
      const post = status === 200 ? readOriginal(body, id) : null;
      return post ? { state: 'shown', post } : { state: 'failed' };
    } catch {
      return { state: 'failed' };
    }
  }

  return {
    isPaused,
    forget: () => known.clear(),
    /** @param {string} url @param {AbortSignal} [signal] @returns {Promise<Answer>} */
    get(url, signal) {
      const link = parseXPostUrl(url);
      const id = statusIdOf(link);
      if (!link || !id) return Promise.resolve({ state: 'failed' });
      const earlier = known.get(id);
      if (earlier) return earlier;
      const answer = inTurn(() => ask(link, id, signal)).then((result) => {
        // Only an answer about the post itself is kept.
        if (result.state !== 'shown' && result.state !== 'gone') known.delete(id);
        return result;
      });
      known.set(id, answer);
      if (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
      return answer;
    },
  };
}

/** What a post answers, as far as its own words say. */
export function repliedTo(post) {
  const [handle] = leadingMentions(post.text);
  return handle ? { xKind: 'reply', xContext: { handle } } : {};
}

/**
 * One entry for the Feed with the exact words of its post, and the post that it answers or quotes above it.
 * @param {import('../../contract.mjs').SourceEntry} entry   As Grok gave it
 * @param {ReturnType<typeof createExactPosts>} exact
 * @returns {Promise<{ entry: any } | { drop: 'gone' | 'other' } | { keep: 'paused' | 'failed' }>}
 */
export async function withExactWords(entry, exact, signal) {
  const answer = await exact.get(entry.url, signal);
  if (answer.state === 'gone') return { drop: 'gone' };
  if (answer.state !== 'shown') return { keep: answer.state };
  const { post } = answer;
  // The number belongs to someone else's post: Grok gave a link that is not of this author.
  if (!sameHandle(post.handle, entry.extra.xHandle)) return { drop: 'other' };

  const { grokNotice: _notice, xContext: said, xKind: saidKind, ...extra } = entry.extra;
  const mentions = leadingMentions(post.text);
  const kind = saidKind && saidKind !== 'post' ? saidKind : mentions.length ? 'reply' : 'post';
  let context = null;
  if (kind === 'reply' || kind === 'quote') {
    const link = parseXPostUrl(said?.url || said?.unchecked);
    const parentId = statusIdOf(link);
    // Grok can name a real post that is not the one answered. Without a citation the reply itself has to name its author.
    const isLikely = parentId && BigInt(parentId) < BigInt(statusIdOf(entry.url))
      && (said.url || (kind === 'reply' && [...mentions, post.handle].some((name) => sameHandle(name, handleFromXPostUrl(link)))));
    const parent = isLikely ? await exact.get(link, signal) : null;
    // Kept as it was until X answers again, so that the post it answers is not lost.
    if (parent?.state === 'paused') return { keep: 'paused' };
    const above = parent?.state === 'shown' && (!said.handle || sameHandle(said.handle, parent.post.handle)) ? parent.post : null;
    const handle = above?.handle || (kind === 'reply' && mentions[0]) || said?.handle;
    context = above
      ? { handle, url: link, summary: above.text, author: above.author, isExact: true, ...(above.lang && { lang: above.lang }), ...(above.links.length && { links: above.links }) }
      : handle ? { handle } : null;
  }
  return { entry: {
    ...entry,
    title: cleanLine(post.text, 110),
    author: post.author && post.author !== post.handle ? `${post.author} (@${post.handle})` : `@${post.handle}`,
    excerpt: cleanLine(post.text, 240),
    body: clip(post.text, 16_000),
    extra: {
      ...extra, xKind: kind, ...(context && { xContext: context }),
      xExact: { ...(post.lang && { lang: post.lang }), ...(post.links.length && { links: post.links }) },
    },
  } };
}
