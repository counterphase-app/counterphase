/**
 * Parser for Grok x_search answers (people and topics).
 *
 * Everything Grok returns is hostile third-party text: hidden/bidi/control characters and HTML are stripped,
 * fields are clipped, links are kept only when valid and cited by xAI, wrong people and stale posts are dropped,
 * duplicates are removed, and truncated JSON is salvaged up to the last complete object.
 * Show nothing rather than something false.
 */
import { normaliseHandle } from './handles.mjs';
import { handleFromXPostUrl, parseWebUrl, parseXPostUrl, statusIdOf } from './links.mjs';

export const GROK_WORDING_NOTICE = "Grok's wording — not the exact post from X.";
export const MAX_RAW_BYTES = 2_000_000;
export const DEFAULT_MAX_AGE_MS = 14 * 86_400_000;
const MAX_FUTURE_MS = 3_600_000;

export const LIMITS = Object.freeze({
  maxName: 50,
  maxHeadline: 120,
  maxSummary: 1200,
  maxPoint: 240,
  maxPoints: 5,
  maxText: 1000,
  maxGist: 240,
  maxContextText: 600,
  maxImage: 200,
  maxImages: 4,
  maxSources: 10,
  maxPostsPerPerson: 3,
  maxTopicPosts: 10,
});

const INLINE_CITATION_RE = /\[\[\d+\]\]\([^)\s]*\)/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const HTML_TAG_RE = /<\/?[a-zA-Z][^>]*>/g;
// Hidden, zero-width, bidi override/isolate, variation selectors, BOM, C0/C1 control chars (keeping \n and \t).
const HIDDEN_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF\uFFF0-\uFFFF]/g;
const TAG_BLOCK_RE = /[\u{E0000}-\u{E007F}]/gu;

export class GrokParseError extends Error {
  /** @param {'unreadable' | 'failed' | 'too_large'} kind @param {string} message */
  constructor(kind, message) {
    super(message);
    this.name = 'GrokParseError';
    this.kind = kind;
  }
}

const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const toInt = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);

/**
 * Strips inline citation markers, HTML tags/comments, hidden/bidi/control characters, normalises whitespace and clips.
 * @param {unknown} raw
 * @param {{ multiline?: boolean, max?: number }} [options]
 * @returns {string}
 */
export function cleanText(raw, { multiline = false, max } = {}) {
  if (typeof raw !== 'string') return '';
  let text = raw
    .replace(INLINE_CITATION_RE, '')
    .replace(HTML_COMMENT_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(HIDDEN_CHARS_RE, '')
    .replace(TAG_BLOCK_RE, '');

  if (multiline) {
    text = text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } else {
    text = text.replace(/\s+/g, ' ').trim();
  }

  if (max && text.length > max) {
    text = `${text.slice(0, max - 1).trimEnd()}…`;
  }
  return text;
}

/** @param {unknown} raw */
export function parseUsage(raw) {
  const u = isRecord(raw) ? raw : {};
  const inputTokens = toInt(u.input_tokens ?? u.prompt_tokens);
  const outputTokens = toInt(u.output_tokens ?? u.completion_tokens);
  const details = isRecord(u.output_tokens_details) ? u.output_tokens_details
    : isRecord(u.completion_tokens_details) ? u.completion_tokens_details : {};
  const reasoningTokens = toInt(details.reasoning_tokens);
  const totalTokens = toInt(u.total_tokens) || (inputTokens + outputTokens + reasoningTokens);

  const toolDetails = isRecord(u.server_side_tool_usage_details) ? u.server_side_tool_usage_details : {};
  const xSearchCalls = toInt(toolDetails.x_search_calls);
  const webSearchCalls = toInt(toolDetails.web_search_calls);
  const xPostsFetched = toInt(toolDetails.x_posts_fetched);
  const xUsersFetched = toInt(toolDetails.x_users_fetched);
  const toolCalls = toInt(u.num_server_side_tools_used) || (xSearchCalls + webSearchCalls);

  let costUsd = null;
  if (typeof u.cost_in_usd_ticks === 'number' && Number.isFinite(u.cost_in_usd_ticks) && u.cost_in_usd_ticks >= 0) {
    costUsd = u.cost_in_usd_ticks / 1e10;
  } else if (typeof u.cost_in_nano_usd === 'number' && Number.isFinite(u.cost_in_nano_usd) && u.cost_in_nano_usd >= 0) {
    costUsd = u.cost_in_nano_usd / 1e9;
  }

  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    toolCalls,
    xSearchCalls,
    webSearchCalls,
    xPostsFetched,
    xUsersFetched,
    costUsd,
  };
}

/** Extracts usage alone, so a run can still be accounted for when its answer cannot be read. */
export function extractUsage(rawInput) {
  const doc = parseRawObject(rawInput, { allowTooLarge: false });
  if (!doc || !isRecord(doc.usage)) return null;
  return parseUsage(doc.usage);
}

function parseRawObject(rawInput, { allowTooLarge = false } = {}) {
  if (isRecord(rawInput)) return rawInput;
  if (typeof rawInput === 'string' || Buffer.isBuffer(rawInput)) {
    const bytes = typeof rawInput === 'string' ? Buffer.byteLength(rawInput, 'utf8') : rawInput.length;
    if (!allowTooLarge && bytes > MAX_RAW_BYTES) throw new GrokParseError('too_large', 'The answer from xAI was too large.');
    try {
      const parsed = JSON.parse(typeof rawInput === 'string' ? rawInput : rawInput.toString('utf8'));
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Extracts text, citations, metadata and usage from an xAI Responses API envelope.
 */
export function parseEnvelope(rawInput) {
  const doc = parseRawObject(rawInput);
  if (!doc) throw new GrokParseError('unreadable', 'The answer from xAI was not valid JSON.');

  if (isRecord(doc.error) && typeof doc.error.message === 'string') {
    throw new GrokParseError('failed', cleanText(doc.error.message, { max: 200 }) || 'xAI reported an error.');
  }
  if (typeof doc.error === 'string' && doc.error.trim()) {
    throw new GrokParseError('failed', cleanText(doc.error, { max: 200 }));
  }
  const status = typeof doc.status === 'string' ? doc.status : 'completed';
  if (status === 'failed') throw new GrokParseError('failed', 'xAI reported the run as failed.');

  let text = '';
  const cited = [];
  const seenCited = new Set();
  const addCited = (rawUrl) => {
    const url = parseXPostUrl(rawUrl) || parseWebUrl(rawUrl);
    if (url && !seenCited.has(url)) {
      seenCited.add(url);
      cited.push(url);
    }
  };

  for (const item of Array.isArray(doc.output) ? doc.output : []) {
    if (!isRecord(item) || item.type !== 'message') continue;
    for (const part of Array.isArray(item.content) ? item.content : []) {
      if (!isRecord(part) || part.type !== 'output_text') continue;
      if (typeof part.text === 'string') text += part.text;
      for (const ann of Array.isArray(part.annotations) ? part.annotations : []) {
        if (isRecord(ann) && ann.type === 'url_citation') addCited(ann.url);
      }
    }
  }
  for (const rawUrl of Array.isArray(doc.citations) ? doc.citations : []) addCited(rawUrl);

  const citedStatusIds = new Set(cited.map(statusIdOf).filter(Boolean));
  return {
    text,
    cited,
    citedStatusIds,
    responseId: cleanText(doc.id, { max: 120 }),
    model: cleanText(doc.model, { max: 64 }),
    usage: parseUsage(doc.usage),
    incomplete: status === 'incomplete',
  };
}

/**
 * Finds a JSON object in the answer text (raw, inside ``` fences, or between first `{` and last `}`).
 */
export function extractJsonObject(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

/**
 * Salvages a truncated JSON object (e.g. cut off at max_output_tokens) up to the last complete
 * nested object or array, closing open brackets.
 */
export function salvageTruncatedJson(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf('{');
  if (start < 0) return null;
  const slice = text.slice(start);
  const stack = [];
  let inString = false;
  let escaped = false;
  const cuts = [];

  for (let i = 0; i < slice.length; i += 1) {
    const ch = slice[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      if (!stack.length) return null;
      const open = stack.pop();
      if ((ch === '}' && open !== '{') || (ch === ']' && open !== '[')) return null;
      if (!stack.length) return null; // Complete object: extractJsonObject would have read it.
      cuts.push({ end: i + 1, open: [...stack] });
    }
  }

  for (const cut of cuts.reverse().slice(0, 64)) {
    let candidate = slice.slice(0, cut.end);
    for (let j = cut.open.length - 1; j >= 0; j -= 1) {
      candidate += cut.open[j] === '{' ? '}' : ']';
    }
    try {
      const parsed = JSON.parse(candidate);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Try earlier cut.
    }
  }
  return null;
}

/** Since November 2010 the number of a post says when it was written. */
export function timeOfId(id) {
  return id.length >= 15 ? Number(BigInt(id) >> 22n) + 1_288_834_974_657 : null;
}

/**
 * When a post was written, by its number, or else by what the answer says. Null when nobody can tell, or when it is
 * too old or in the future: such a post is not shown, because it would look new.
 */
function timeOf(id, raw, { nowMs, maxAgeMs }) {
  const time = timeOfId(id) ?? (typeof raw === 'string' ? Date.parse(raw.trim()) : NaN);
  return time >= nowMs - maxAgeMs && time <= nowMs + MAX_FUTURE_MS ? time : null;
}

/**
 * The link and author of a real post: a status link that names the account that is given as its author.
 * Null for anything else, such as a comment on an account or a summary of several posts.
 */
function postLinkOf(rawUrl, rawHandle) {
  const url = parseXPostUrl(rawUrl);
  const handle = url && handleFromXPostUrl(url);
  return handle && normaliseHandle(rawHandle)?.toLowerCase() === handle.toLowerCase() ? { url, id: statusIdOf(url), handle } : null;
}

/** What Grok says is in the pictures. Never a link. */
const picturesOf = (raw) => (Array.isArray(raw) ? raw : [])
  .map((one) => cleanText(one, { max: LIMITS.maxImage }))
  .filter((one) => one && !/\w:\/\/|www\./i.test(one))
  .slice(0, LIMITS.maxImages);

function parseRef(raw, citedStatusIds) {
  if (!isRecord(raw)) return null;
  const text = cleanText(raw.text, { multiline: true, max: LIMITS.maxContextText });
  const handle = normaliseHandle(raw.handle);
  const url = parseXPostUrl(raw.url);
  const id = url ? statusIdOf(url) : null;
  const link = id ? url : null;
  if (!text && !handle && !link) return null;
  const urlHandle = link ? handleFromXPostUrl(link) : null;
  return {
    handle: urlHandle || handle || null,
    displayName: cleanText(raw.display_name, { max: LIMITS.maxName }) || null,
    url: link,
    text,
    ...(id && !citedStatusIds.has(id) ? { uncited: true } : {}),
  };
}

function parseKindAndContext(raw, citedStatusIds) {
  const reply = parseRef(raw.in_reply_to, citedStatusIds);
  const quoted = parseRef(raw.quoted, citedStatusIds);
  const legacy = parseRef(raw.context, citedStatusIds);
  const rawKind = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : '';
  let kind = ['post', 'reply', 'quote', 'repost'].includes(rawKind) ? rawKind : 'post';
  if (kind === 'post' && reply) kind = 'reply';
  if (kind === 'post' && quoted) kind = 'quote';
  if (kind === 'reply') return { kind, context: reply || legacy || null };
  if (kind === 'quote' || kind === 'repost') return { kind, context: quoted || legacy || null };
  return { kind: 'post', context: null };
}

function isBareReply(post) {
  if (post.kind !== 'reply' || post.context?.text || post.images.length) return false;
  const words = post.text.split(/\s+/).filter(Boolean);
  return words.length <= 3 && post.text.length <= 24;
}

/**
 * Parses a Favourite people answer (`people[]` schema).
 * Drops people not in `batch`, uncited or invalid links, stale posts (e.g. from last year),
 * bare replies, empty text and duplicates.
 *
 * @param {unknown} rawInput
 * @param {{ batch: string[], nowMs: number, maxAgeMs?: number, perPerson?: number, leaveOutReplies?: boolean }} options
 */
export function parsePeopleAnswer(rawInput, { batch, nowMs, maxAgeMs = DEFAULT_MAX_AGE_MS, perPerson = LIMITS.maxPostsPerPerson, leaveOutReplies = false }) {
  const env = parseEnvelope(rawInput);
  const json = extractJsonObject(env.text) || salvageTruncatedJson(env.text);
  if (!json) {
    throw new GrokParseError('unreadable', env.text.trim() ? 'The answer was not the JSON asked for.' : 'No answer text.');
  }

  /** @type {Map<string, string>} */
  const inBatch = new Map();
  for (const h of Array.isArray(batch) ? batch : []) {
    const clean = normaliseHandle(h);
    if (clean) inBatch.set(clean.toLowerCase(), clean);
  }

  const digests = new Map();
  let dropped = 0;
  let notAPost = 0;
  let repliesLeftOut = 0;

  const getDigest = (key) => digests.get(key) || {
    handle: inBatch.get(key) || key,
    displayName: null,
    headline: '',
    summary: '',
    keyPoints: [],
    posts: [],
  };

  for (const rawPerson of Array.isArray(json.people) ? json.people : []) {
    if (!isRecord(rawPerson)) continue;
    const rawPosts = Array.isArray(rawPerson.posts) ? rawPerson.posts : [];
    const personHandle = normaliseHandle(rawPerson.handle);
    const key = personHandle ? personHandle.toLowerCase() : '';
    if (!inBatch.has(key)) {
      dropped += rawPosts.length || 1;
      continue;
    }

    const digest = getDigest(key);
    if (!digest.displayName) digest.displayName = cleanText(rawPerson.display_name, { max: LIMITS.maxName }) || null;
    if (!digest.headline) digest.headline = cleanText(rawPerson.headline, { max: LIMITS.maxHeadline });
    if (!digest.summary) digest.summary = cleanText(rawPerson.summary, { multiline: true, max: LIMITS.maxSummary });
    if (!digest.keyPoints.length && Array.isArray(rawPerson.key_points)) {
      digest.keyPoints = rawPerson.key_points
        .map((p) => cleanText(p, { max: LIMITS.maxPoint }))
        .filter(Boolean)
        .slice(0, LIMITS.maxPoints);
    }
    digests.set(key, digest);

    for (const rawPost of rawPosts) {
      const link = isRecord(rawPost) && postLinkOf(rawPost.url, rawPost.handle || rawPost.author_handle
        // Without a name of its own a post is by the person it is listed under, and a repost by whoever its link names.
        || (String(rawPost.kind).trim().toLowerCase() === 'repost' ? handleFromXPostUrl(rawPost.url) : rawPerson.handle));
      if (!link) { dropped += 1; notAPost += 1; continue; }
      const { url, id, handle: authorHandle } = link;
      if (!env.citedStatusIds.has(id)) { dropped += 1; continue; }

      const text = cleanText(rawPost.text ?? rawPost.gist, { multiline: true, max: LIMITS.maxText });
      if (!text) { dropped += 1; continue; }

      const timeMs = timeOf(id, rawPost.time, { nowMs, maxAgeMs });
      if (timeMs === null) { dropped += 1; continue; }

      const { kind, context } = parseKindAndContext(rawPost, env.citedStatusIds);
      const images = picturesOf(rawPost.images);

      /** @type {any} */
      const post = {
        id,
        url,
        handle: authorHandle,
        displayName: cleanText(rawPost.display_name, { max: LIMITS.maxName }) || null,
        timeMs,
        kind,
        text,
        context,
        images,
        notice: GROK_WORDING_NOTICE,
      };

      let owner;
      if (post.kind === 'repost') {
        owner = key;
        post.repostedBy = inBatch.get(key);
      } else {
        const authorKey = authorHandle.toLowerCase();
        if (!inBatch.has(authorKey)) { dropped += 1; continue; }
        owner = authorKey;
        post.handle = inBatch.get(authorKey);
      }

      if (leaveOutReplies && post.kind === 'reply') { repliesLeftOut += 1; continue; }
      if (isBareReply(post)) { dropped += 1; continue; }
      const ownerDigest = getDigest(owner);
      ownerDigest.posts.push(post);
      digests.set(owner, ownerDigest);
    }
  }

  const people = [];
  const seenIds = new Set();
  const limit = Math.max(1, perPerson);
  // Only selected posts claim IDs. Batch order settles shared IDs across accounts.
  for (const key of inBatch.keys()) {
    const digest = digests.get(key);
    if (!digest?.posts.length) continue;
    const candidates = digest.posts.sort((a, b) => b.timeMs - a.timeMs
      || b.id.length - a.id.length || b.id.localeCompare(a.id));
    digest.posts = [];
    for (const post of candidates) {
      if (digest.posts.length >= limit) break;
      if (seenIds.has(post.id)) continue;
      seenIds.add(post.id);
      if (!post.displayName && post.kind !== 'repost') post.displayName = digest.displayName;
      digest.posts.push(post);
    }
    if (digest.posts.length) people.push(digest);
  }
  people.sort((a, b) => (b.posts[0]?.timeMs ?? 0) - (a.posts[0]?.timeMs ?? 0));

  const shown = new Set(people.map((p) => p.handle.toLowerCase()));
  const quiet = [...inBatch.values()].filter((h) => !shown.has(h.toLowerCase()));
  const posts = people.flatMap((p) => p.posts);

  return {
    responseId: env.responseId,
    model: env.model,
    people,
    posts,
    quiet,
    usage: env.usage,
    incomplete: env.incomplete,
    dropped,
    notAPost,
    repliesLeftOut,
  };
}

/**
 * Parses a topic research answer (`headline`, `summary`, `key_points`, `notable_posts[]`).
 * Drops uncited/invalid links, stale posts, empty gists and duplicates.
 *
 * @param {unknown} rawInput
 * @param {{ nowMs: number, maxAgeMs?: number, maxPosts?: number }} options
 */
export function parseTopicAnswer(rawInput, { nowMs, maxAgeMs = DEFAULT_MAX_AGE_MS, maxPosts = 8 }) {
  const env = parseEnvelope(rawInput);
  const json = extractJsonObject(env.text) || salvageTruncatedJson(env.text);
  if (!json) {
    throw new GrokParseError('unreadable', env.text.trim() ? 'The answer was not the JSON asked for.' : 'No answer text.');
  }

  const headline = cleanText(json.headline, { max: LIMITS.maxHeadline });
  const summary = cleanText(json.summary, { multiline: true, max: LIMITS.maxSummary });
  // No posts is a fine answer. An answer without even that list is not one.
  if (!headline && !summary && !Array.isArray(json.notable_posts)) {
    throw new GrokParseError('unreadable', 'The answer was empty.');
  }

  const keyPoints = (Array.isArray(json.key_points) ? json.key_points : [])
    .map((p) => cleanText(p, { max: LIMITS.maxPoint }))
    .filter(Boolean)
    .slice(0, LIMITS.maxPoints);

  const citedWeb = new Set(env.cited.filter((u) => !parseXPostUrl(u)));
  const posts = [];
  const seenIds = new Set();
  let dropped = 0;
  let notAPost = 0;
  const limit = Math.max(1, Math.min(LIMITS.maxTopicPosts, maxPosts));

  for (const rawPost of Array.isArray(json.notable_posts) ? json.notable_posts : []) {
    if (posts.length >= limit) break;
    // Without a link that Grok really found, nobody can check whether this person wrote it.
    const link = isRecord(rawPost) && postLinkOf(rawPost.url, rawPost.author_handle || rawPost.handle);
    if (!link) { dropped += 1; notAPost += 1; continue; }
    const { url, id, handle } = link;
    if (!env.citedStatusIds.has(id)) { dropped += 1; continue; }

    const gist = cleanText(rawPost.gist ?? rawPost.text, { max: LIMITS.maxGist });
    if (!gist) { dropped += 1; continue; }

    const timeMs = timeOf(id, rawPost.time, { nowMs, maxAgeMs });
    if (timeMs === null) { dropped += 1; continue; }

    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const { kind, context } = parseKindAndContext(rawPost, env.citedStatusIds);
    const images = picturesOf(rawPost.images);

    posts.push({
      id,
      url,
      handle,
      displayName: cleanText(rawPost.display_name, { max: LIMITS.maxName }) || null,
      gist,
      timeMs,
      kind,
      context,
      images,
      notice: GROK_WORDING_NOTICE,
    });
  }

  // The words about the topic were once shown as a post when there was none.
  if (!posts.length && (headline || summary)) notAPost += 1;

  const sources = [...citedWeb].slice(0, LIMITS.maxSources);
  return {
    responseId: env.responseId,
    model: env.model,
    headline: headline || cleanText(summary, { max: LIMITS.maxHeadline }),
    summary,
    keyPoints,
    posts,
    sources,
    usage: env.usage,
    incomplete: env.incomplete,
    dropped,
    notAPost,
  };
}
