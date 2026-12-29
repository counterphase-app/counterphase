/**
 * Converts validated Grok people and topic results into Feed `SourceEntry` items.
 * Every item is one real post with its link. It carries the plain notice that the wording is Grok's until exact.mjs has the
 * post's own words.
 */
import crypto from 'node:crypto';
import { cleanText, GROK_WORDING_NOTICE } from './parser.mjs';

export const FAVOURITES_SOURCE_ID = 'social:x:favourites';
export const topicSourceId = (topicId) => `social:x:topic:${topicId}`;

export function makeTopicId(query) {
  const norm = String(query || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `g${crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 12)}`;
}

function postDetails({ kind, context }) {
  return {
    xKind: kind,
    ...(context && { xContext: {
      ...(context.handle && { handle: context.handle }),
      ...(context.url && (context.uncited ? { unchecked: context.url } : { url: context.url })),
      ...(context.text && { summary: context.text }),
    } }),
  };
}

function formatPostBody(post) {
  const lines = [post.text || post.gist || ''];
  if (post.context) {
    const label = post.kind === 'reply' ? 'Replying to' : post.kind === 'repost' ? 'Original post by' : 'Quoting';
    const who = post.context.handle ? `@${post.context.handle}` : 'another post';
    lines.push(post.context.text ? `${label} ${who}: ${post.context.text}` : `${label} ${who}`);
  }
  for (const img of post.images || []) {
    lines.push(`Picture: ${img}`);
  }
  lines.push(GROK_WORDING_NOTICE);
  return lines.filter(Boolean).join('\n\n');
}

/**
 * Converts parsed Favourite people posts into `SourceEntry[]` for `social:x:favourites`.
 * @param {ReturnType<import('./parser.mjs').parsePeopleAnswer>} parsed
 */
export function peopleResultToEntries(parsed) {
  return parsed.posts.map((post) => {
    const author = post.displayName ? `${post.displayName} (@${post.handle})` : `@${post.handle}`;
    const title = cleanText(post.text, { max: 110 });
    return {
      externalId: `x-post-${post.id}`,
      kind: /** @type {const} */ ('social'),
      sourceLabel: 'X via Grok',
      title,
      author,
      excerpt: cleanText(post.text, { max: 240 }),
      body: formatPostBody(post),
      url: post.url,
      publishedAt: post.timeMs,
      extra: {
        network: 'X',
        via: 'grok-x',
        grokNotice: GROK_WORDING_NOTICE,
        xHandle: post.handle,
        ...postDetails(post),
        ...(post.repostedBy ? { repostedBy: post.repostedBy } : {}),
      },
    };
  });
}

/**
 * Converts a parsed topic answer into `SourceEntry[]` for `social:x:topic:<id>`.
 * One Feed post per notable post. What Grok says about the topic itself is not a post, so it never becomes one.
 *
 * @param {{ id: string, label?: string, query: string }} topic
 * @param {ReturnType<import('./parser.mjs').parseTopicAnswer>} parsed
 */
export function topicResultToEntries(topic, parsed) {
  const topicLabel = topic.label || cleanText(topic.query, { max: 40 });
  const sourceLabel = `X via Grok · ${topicLabel}`;

  return parsed.posts.map((post) => ({
    externalId: `x-topic-${topic.id}-${post.id}`,
    kind: /** @type {const} */ ('social'),
    sourceLabel,
    title: cleanText(post.gist, { max: 110 }),
    author: post.displayName ? `${post.displayName} (@${post.handle})` : `@${post.handle}`,
    excerpt: post.gist,
    body: formatPostBody(post),
    url: post.url,
    publishedAt: post.timeMs,
    extra: {
      network: 'X',
      via: 'grok-x',
      grokNotice: GROK_WORDING_NOTICE,
      topicId: topic.id,
      topicLabel,
      ...postDetails(post),
      xHandle: post.handle,
    },
  }));
}
