/**
 * Save links from an agent chat into Saved / Read later, with URL normalisation, deduplication,
 * safe fetching, type detection, agent attribution, and optional consumed ('finished') marking.
 */
import { CounterphaseError } from '../../errors.mjs';
import { decodeBody, parseFeed } from '../../feed-parser.mjs';
import { linkKey } from '../../feed-store.mjs';
import { itemIdOf } from '../../item-id.mjs';
import { assertFetchableUrl } from '../../safe-fetch.mjs';
import { urlCarriesSecret } from '../../secrets-guard.mjs';
import { cleanLine, cleanParagraphs, clip, decodeEntities, safeHttpUrl } from '../../text.mjs';
import { MIN_WORDS, readArticle } from './article.mjs';
import { elementsIn, parseHtml } from './html-tree.mjs';

export const MAX_LINKS = 20;
export const CONSUMED_KINDS = Object.freeze(['read', 'watched', 'listened']);

const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const LINK_TIMEOUT_MS = 12_000;
const MAX_BODY_CHARS = 12_000;
const MAX_NOTE_CHARS = 20_000;
const MAX_STORED_NOTE = 100_000;
const MAX_TITLE_CHARS = 300;
const MAX_CONCURRENCY = 4;

const TRACKING_PARAM_RE = /^(?:utm_|at_|fbclid$|gclid$|dclid$|gbraid$|wbraid$|msclkid$|yclid$|igshid$|twclid$|ttclid$|li_fat_id$|mc_cid$|mc_eid$|mkt_tok$|_hsenc$|_hsmi$|vero_id$|spm$|ref$|ref_src$|ref_url$|cmp$)/i;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const YOUTUBE_ID_RE = /^[\w-]{11}$/;
const ARTICLE_LD_TYPES = new Set(['article', 'newsarticle', 'blogposting', 'techarticle', 'scholarlyarticle', 'report', 'essay', 'opinionnewsarticle', 'analysisnewsarticle']);

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Extract a YouTube video id from watch/short/live/embed/youtu.be URLs. */
export function youtubeVideoId(input) {
  let url;
  try {
    url = input instanceof URL ? input : new URL(String(input));
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!['http:', 'https:'].includes(url.protocol) || !YOUTUBE_HOSTS.has(host)) return null;
  const [first, second] = url.pathname.split('/').filter(Boolean);
  const id = host === 'youtu.be' ? first : first === 'watch' ? url.searchParams.get('v') : ['shorts', 'live', 'embed'].includes(first) ? second : null;
  return YOUTUBE_ID_RE.test(id || '') ? id : null;
}

/**
 * Validate and normalise a public http/https link, stripping common tracking parameters.
 * Throws CounterphaseError for invalid, private/local or secret-bearing addresses.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normaliseLinkUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) throw invalid('A link must be a web address.');
  const url = assertFetchableUrl(trimmed);
  if (urlCarriesSecret(url.href)) {
    throw new CounterphaseError('Links that contain a key, token or password aren’t saved.', 'secret_refused');
  }
  const host = url.hostname.toLowerCase();
  const isYt = YOUTUBE_HOSTS.has(host);
  const isSpotify = host === 'open.spotify.com';
  const isX = /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(host);
  for (const name of [...url.searchParams.keys()]) {
    const lower = name.toLowerCase();
    if (TRACKING_PARAM_RE.test(name)) url.searchParams.delete(name);
    else if (isYt && ['si', 'feature', 'pp', 'ab_channel'].includes(lower)) url.searchParams.delete(name);
    else if (isSpotify && lower === 'si') url.searchParams.delete(name);
    else if (isX && ['s', 't'].includes(lower)) url.searchParams.delete(name);
  }
  if (/^#\d*$/.test(url.hash)) url.hash = '';
  return url.href;
}

/**
 * Canonical deduplication key for comparing links (same page with/without tracking params,
 * www, trailing slash, http/https, or youtu.be vs youtube.com/watch?v=).
 * @param {string} rawUrl
 * @returns {string}
 */
export function canonicalLinkKey(rawUrl) {
  if (!rawUrl) return '';
  let normalised;
  try {
    normalised = normaliseLinkUrl(rawUrl);
  } catch {
    return linkKey(rawUrl);
  }
  const yt = youtubeVideoId(normalised);
  if (yt) return `youtube:${yt}`;
  const existing = linkKey(normalised);
  if (existing) return existing;
  try {
    const url = new URL(normalised);
    const host = url.host.toLowerCase().replace(/^www\./, '');
    const pathname = url.pathname.replace(/\/$/, '') || '/';
    return `${host}${pathname}${url.search}${url.hash}`;
  } catch {
    return '';
  }
}

/** Find an existing item visible through `door` that matches `rawUrl` by canonical URL. */
function findExistingByUrl(door, rawUrl) {
  const direct = door.findByLink(rawUrl);
  if (direct) return direct;
  const key = canonicalLinkKey(rawUrl);
  if (!key) return null;
  for (const entry of door.listAll().values()) {
    if (!entry.isHere || entry.kind === 'note' || !entry.url) continue;
    if (canonicalLinkKey(entry.url) === key) {
      const found = door.getItem(entry.id);
      if (found) return found;
    }
  }
  return null;
}

function savedSourceId(urlString) {
  const host = new URL(urlString).hostname.toLowerCase().replace(/^www\./, '').replace(/[^a-z0-9.-]+/g, '-');
  return `saved:${(host || 'web').slice(0, 180)}`;
}

function withCharset(type, body) {
  if (/charset/i.test(type)) return type;
  const found = /<meta[^>]{0,200}charset\s*=\s*["']?([\w.:-]{2,40})/i.exec(body.subarray(0, 4096).toString('latin1'))?.[1];
  return found ? `${type}; charset=${found}` : type;
}

const wordsOf = (runs) => runs.map(({ text }) => text).join('');
function readBlock(block) {
  if (block.type === 'quote') return block.parts.map(wordsOf).join('\n');
  if (block.type === 'list') return block.items.map((runs) => `- ${wordsOf(runs)}`).join('\n');
  if (block.type === 'code') return block.text;
  return block.type === 'picture' ? '' : wordsOf(block.runs);
}

function parseIsoDuration(value) {
  if (typeof value !== 'string') return undefined;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(value.trim());
  if (!match) return undefined;
  const sec = Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
  return sec > 0 && sec <= 48 * 3600 ? sec : undefined;
}

function parseJsonLd(html) {
  const objects = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) && objects.length < 20) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const queue = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length && objects.length < 40) {
        const one = queue.shift();
        if (!one || typeof one !== 'object') continue;
        if (Array.isArray(one['@graph'])) queue.push(...one['@graph']);
        else objects.push(one);
      }
    } catch {
      // Malformed JSON-LD is ignored.
    }
  }
  return objects;
}

function jsonLdTypes(objects) {
  const types = [];
  for (const obj of objects) {
    const raw = obj['@type'];
    if (typeof raw === 'string') types.push(raw.toLowerCase());
    else if (Array.isArray(raw)) for (const t of raw) if (typeof t === 'string') types.push(t.toLowerCase());
  }
  return types;
}

function jsonLdName(value) {
  if (typeof value === 'string') return cleanLine(value, 200);
  if (Array.isArray(value)) return value.map(jsonLdName).find(Boolean) || '';
  if (value && typeof value === 'object') return cleanLine(String(value.name || ''), 200);
  return '';
}

function extractHtmlMeta(html, finalUrl) {
  const headSlice = html.slice(0, 128_000);
  const titleMatch = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i.exec(headSlice);
  const rawTagTitle = titleMatch?.[1] ? cleanLine(decodeEntities(titleMatch[1].replace(/<[^>]*>/g, '')), MAX_TITLE_CHARS) : '';
  const root = parseHtml(html);
  const all = elementsIn(root);
  const metas = all.filter(({ name }) => name === 'meta');
  const meta = (...names) => {
    for (const wanted of names) {
      const found = metas.find(({ attrs }) => String(attrs.property || attrs.name || '').toLowerCase() === wanted && attrs.content);
      if (found) return cleanLine(found.attrs.content, 500);
    }
    return '';
  };
  const base = safeHttpUrl(all.find(({ name, attrs }) => name === 'base' && attrs.href)?.attrs.href, finalUrl) || finalUrl;
  const ld = parseJsonLd(html);
  const ldTypes = jsonLdTypes(ld);
  const ldHeadline = ld.map((obj) => cleanLine(String(obj.headline || obj.name || ''), MAX_TITLE_CHARS)).find(Boolean) || '';
  const ldAuthor = ld.map((obj) => jsonLdName(obj.author)).find(Boolean) || '';
  const ldPublisher = ld.map((obj) => jsonLdName(obj.publisher)).find(Boolean) || '';
  const ldDescription = ld.map((obj) => cleanLine(String(obj.description || ''), 500)).find(Boolean) || '';
  const ldDuration = ld.map((obj) => parseIsoDuration(obj.duration || obj.timeRequired)).find(Boolean);
  const ldAudio = ld.map((obj) => safeHttpUrl(obj.associatedMedia?.contentUrl || obj.audio?.contentUrl || obj.contentUrl, base))
    .find((href) => href && /^https:\/\//i.test(href) && /\.(?:mp3|m4a|ogg|opus|wav|aac)(?:$|\?)/i.test(href));

  // Look for audio URLs in meta/link/audio tags (note: parseHtml skips <audio>, so check link/meta + lightweight regex for <audio>/<source>).
  const enclosureAudio = all.find(({ name, attrs }) => name === 'link' && String(attrs.rel || '').toLowerCase() === 'enclosure' && /^audio\//i.test(String(attrs.type || '')) && attrs.href)?.attrs.href;
  const audioTagMatch = /<(?:audio|source)\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/i.exec(html);
  const audioTagSrc = audioTagMatch?.[1] && (/type\s*=\s*["']audio\//i.test(audioTagMatch[0]) || /\.(?:mp3|m4a|ogg|opus|wav|aac)(?:$|\?)/i.test(audioTagMatch[1])) ? audioTagMatch[1] : '';
  const audioUrl = [meta('og:audio:secure_url', 'og:audio', 'og:audio:url'), enclosureAudio, audioTagSrc, ldAudio]
    .map((candidate) => safeHttpUrl(candidate, base))
    .find((href) => href && /^https:\/\//i.test(href)) || '';
  const audioMime = meta('og:audio:type') || 'audio/mpeg';

  const hasArticleElement = all.some(({ name }) => name === 'article');
  const picture = safeHttpUrl(meta('og:image', 'og:image:url', 'twitter:image'), base) || undefined;
  const ogTitle = meta('og:title', 'twitter:title');
  return {
    title: ogTitle || rawTagTitle || ldHeadline,
    tagTitle: rawTagTitle,
    description: meta('og:description', 'twitter:description', 'description') || ldDescription,
    siteName: meta('og:site_name') || ldPublisher,
    author: meta('author', 'article:author', 'twitter:creator') || ldAuthor,
    ogType: meta('og:type').toLowerCase(),
    generator: meta('generator').toLowerCase(),
    fediverseCreator: meta('fediverse:creator'),
    picture,
    audioUrl,
    audioMime,
    durationSec: ldDuration,
    ldTypes,
    hasArticleElement,
  };
}

function isVideoHostUrl(urlString) {
  const { hostname, pathname } = new URL(urlString);
  const host = hostname.toLowerCase();
  if (youtubeVideoId(urlString)) return true;
  if (/^(?:www\.)?vimeo\.com$/.test(host) && /^\/\d+(?:\/|$)/.test(pathname)) return true;
  if (/^(?:www\.)?tiktok\.com$/.test(host) && /\/video\/\d+/.test(pathname)) return true;
  if (/^(?:www\.)?twitch\.tv$/.test(host) && /^\/videos\/\d+/.test(pathname)) return true;
  if (/^(?:www\.)?dailymotion\.com$/.test(host) && /^\/video\//.test(pathname)) return true;
  if (/^(?:www\.)?nebula\.tv$/.test(host) && /^\/videos\//.test(pathname)) return true;
  return false;
}

function isPodcastHostUrl(urlString) {
  const { hostname, pathname } = new URL(urlString);
  const host = hostname.toLowerCase();
  if (host === 'podcasts.apple.com' && /\/podcast\//.test(pathname)) return true;
  if (host === 'open.spotify.com' && /^\/episode\//.test(pathname)) return true;
  if (/^(?:www\.)?overcast\.fm$/.test(host) && /^\/\+[A-Za-z0-9_-]+/.test(pathname)) return true;
  if (/^(?:www\.)?(?:pocketcasts\.com|pca\.st)$/.test(host) && pathname.length > 1) return true;
  if (/^(?:share\.)?transistor\.fm$/.test(host) && /^\/(?:s|e)\//.test(pathname)) return true;
  if (host === 'simplecast.com' && /\/episodes\//.test(pathname)) return true;
  if (/^(?:www\.)?(?:pod\.link|episodes\.fm|castro\.fm)$/.test(host) && pathname.length > 1) return true;
  return false;
}

function detectSocialNetwork(urlString, meta = {}) {
  const { hostname, pathname } = new URL(urlString);
  const host = hostname.toLowerCase();
  if (host === 'bsky.app' && /^\/profile\/[^/]+\/post\/[^/]+/.test(pathname)) return 'Bluesky';
  if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(host) && /^\/[^/]+\/status\/\d+/.test(pathname)) return 'X';
  if (/^(?:www\.)?threads\.(?:net|com)$/.test(host) && /^\/@[^/]+\/post\/[^/]+/.test(pathname)) return 'Threads';
  if (/^(?:www\.)?linkedin\.com$/.test(host) && /^\/(?:posts\/|feed\/update\/)/.test(pathname)) return 'LinkedIn';
  if (/^(?:www\.|old\.)?reddit\.com$/.test(host) && /^\/r\/[^/]+\/comments\//.test(pathname)) return 'Reddit';
  if (/^\/@[\w.-]+\/\d+\/?$/.test(pathname) || /^\/users\/[\w.-]+\/statuses\/\d+\/?$/.test(pathname)) return 'Mastodon';
  if (meta.generator?.includes('mastodon') && /\/\d+\/?$/.test(pathname)) return 'Mastodon';
  return '';
}

function hostFallbackTitle(urlString) {
  const url = new URL(urlString);
  const segment = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '').replace(/[-_]+/g, ' ').trim();
  const host = url.hostname.replace(/^www\./i, '');
  return cleanLine(segment ? `${segment} — ${host}` : host, MAX_TITLE_CHARS) || host;
}

function httpErrorReason(status) {
  if ([401, 402, 403].includes(status)) return `The site refused access (HTTP ${status}).`;
  if ([404, 410].includes(status)) return `The page wasn’t found (HTTP ${status}).`;
  if (status === 429) return 'Too many requests for this site right now (HTTP 429).';
  if (status >= 500) return `The site returned an error (HTTP ${status}).`;
  return `The site returned HTTP ${status}.`;
}

/**
 * Fetch a single normalised public URL through `fetchFn`, detect its type, and build a SourceEntry.
 * @param {string} cleanUrl
 * @param {{ fetchFn: typeof import('../../safe-fetch.mjs').safeFetch, callerTitle?: string, now: number }} options
 */
export async function fetchAndClassifyLink(cleanUrl, { fetchFn, callerTitle = '', now }) {
  assertFetchableUrl(cleanUrl);
  const answer = await fetchFn(cleanUrl, {
    headers: { Accept: 'text/html,application/xhtml+xml,application/rss+xml,application/atom+xml,application/xml,application/feed+json,audio/*,video/*,*/*;q=0.5' },
    maxBytes: MAX_PAGE_BYTES,
    timeoutMs: LINK_TIMEOUT_MS,
  });
  const finalUrl = normaliseLinkUrl(answer.url || cleanUrl);
  if (answer.status < 200 || answer.status >= 300) {
    throw new CounterphaseError(httpErrorReason(answer.status), 'http_status');
  }

  const contentType = String(answer.headers?.['content-type'] || '');
  const mime = contentType.split(';')[0].trim().toLowerCase();
  const host = new URL(finalUrl).hostname.replace(/^www\./i, '');
  const bodyBuf = Buffer.isBuffer(answer.body) ? answer.body : Buffer.from(answer.body || '');
  const headText = bodyBuf.subarray(0, 512).toString('utf8').trimStart();

  // 1. RSS / Atom / JSON Feed (e.g. podcast feed episode or article feed link).
  const looksFeed = /\b(?:rss|atom|xml|feed\+json)\b/i.test(mime)
    || (!/^text\/html\b/i.test(mime) && /^(?:<\?xml\b|<rss\b|<feed\b|<rdf:RDF\b)/i.test(headText));
  if (looksFeed && bodyBuf.length) {
    try {
      const parsed = parseFeed(bodyBuf, { contentType, url: finalUrl, now });
      if (parsed.entries.length) {
        const frag = new URL(finalUrl).hash.slice(1);
        const entry = (frag && parsed.entries.find((e) => e.guid === frag || e.url?.includes(frag))) || parsed.entries[0];
        const isPodcast = entry.kind === 'podcast' || Boolean(entry.media?.mimeType?.startsWith('audio/'));
        const isVideo = entry.kind === 'video' || Boolean(youtubeVideoId(entry.url || finalUrl));
        const kind = isPodcast ? 'podcast' : isVideo ? 'video' : 'reading';
        const detectedType = isPodcast ? 'podcast' : isVideo ? 'video' : 'article';
        const entryUrl = safeHttpUrl(entry.url) ? normaliseLinkUrl(entry.url) : finalUrl;
        return {
          finalUrl,
          itemUrl: entryUrl,
          kind,
          detectedType,
          sourceLabel: cleanLine(parsed.title || host, 200) || host,
          title: cleanLine(callerTitle || entry.title || parsed.title || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
          author: cleanLine(entry.author || parsed.title || host, 200),
          excerpt: cleanLine(entry.excerpt || '', 400),
          body: clip(entry.body || entry.excerpt || '', MAX_BODY_CHARS),
          ...(entry.media ? { media: entry.media } : {}),
          ...(entry.picture ? { picture: entry.picture } : {}),
          extra: {},
        };
      }
    } catch {
      // Not a valid feed; continue with HTML/other classification.
    }
  }

  // 2. Direct audio file -> podcast episode.
  if (mime.startsWith('audio/')) {
    return {
      finalUrl,
      itemUrl: finalUrl,
      kind: 'podcast',
      detectedType: 'podcast',
      sourceLabel: host,
      title: cleanLine(callerTitle || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
      author: host,
      excerpt: '',
      body: '',
      ...(finalUrl.startsWith('https://') ? { media: { url: finalUrl, mimeType: mime } } : {}),
      extra: {},
    };
  }

  // 3. Direct video file -> video.
  if (mime.startsWith('video/')) {
    return {
      finalUrl,
      itemUrl: finalUrl,
      kind: 'video',
      detectedType: 'video',
      sourceLabel: host,
      title: cleanLine(callerTitle || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
      author: host,
      excerpt: '',
      body: '',
      ...(finalUrl.startsWith('https://') ? { media: { url: finalUrl, mimeType: mime } } : {}),
      extra: {},
    };
  }

  // 4. HTML page.
  const isHtml = /^(?:text\/html|application\/xhtml\+xml)$/.test(mime) || (!mime && /^<!doctype\s+html|<html\b/i.test(headText));
  if (isHtml) {
    const html = decodeBody(bodyBuf, withCharset(contentType || 'text/html', bodyBuf));
    const meta = extractHtmlMeta(html, finalUrl);
    const ytId = youtubeVideoId(finalUrl);
    const socialNetwork = detectSocialNetwork(finalUrl, meta);

    // 4a. Video (including YouTube).
    if (ytId || isVideoHostUrl(finalUrl) || meta.ogType.startsWith('video') || meta.ldTypes.includes('videoobject')) {
      const cleanTitle = ytId ? meta.title.replace(/\s*-\s*YouTube\s*$/i, '').trim() : meta.title;
      const picture = meta.picture || (ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : undefined);
      const sourceLabel = cleanLine(ytId ? (meta.author || 'YouTube') : (meta.siteName || host), 200) || host;
      return {
        finalUrl,
        itemUrl: finalUrl,
        kind: 'video',
        detectedType: 'video',
        sourceLabel,
        title: cleanLine(callerTitle || cleanTitle || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
        author: cleanLine(meta.author || sourceLabel, 200),
        excerpt: cleanLine(meta.description, 400),
        body: clip(cleanParagraphs(meta.description), MAX_BODY_CHARS),
        ...(meta.durationSec && !ytId ? { media: undefined } : {}),
        ...(picture ? { picture } : {}),
        extra: {},
      };
    }

    // 4b. Podcast episode page.
    const isPodcast = isPodcastHostUrl(finalUrl)
      || Boolean(meta.audioUrl)
      || meta.ogType.includes('podcast')
      || meta.ldTypes.some((t) => ['podcastepisode', 'radioepisode', 'audioobject'].includes(t));
    if (isPodcast) {
      const sourceLabel = cleanLine(meta.siteName || host, 200) || host;
      const media = meta.audioUrl ? { url: meta.audioUrl, mimeType: meta.audioMime, ...(meta.durationSec ? { durationSec: meta.durationSec } : {}) } : undefined;
      return {
        finalUrl,
        itemUrl: finalUrl,
        kind: 'podcast',
        detectedType: 'podcast',
        sourceLabel,
        title: cleanLine(callerTitle || meta.title || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
        author: cleanLine(meta.author || sourceLabel, 200),
        excerpt: cleanLine(meta.description, 400),
        body: clip(cleanParagraphs(meta.description), MAX_BODY_CHARS),
        ...(media ? { media } : {}),
        ...(meta.picture ? { picture: meta.picture } : {}),
        extra: {},
      };
    }

    // 4c. Social post.
    if (socialNetwork) {
      const sourceLabel = cleanLine(meta.author || meta.siteName || socialNetwork, 200) || socialNetwork;
      const postBody = cleanParagraphs(meta.description) || cleanLine(meta.title, 400);
      return {
        finalUrl,
        itemUrl: finalUrl,
        kind: 'social',
        detectedType: 'social',
        sourceLabel,
        title: cleanLine(callerTitle || meta.title || clip(postBody, 110) || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
        author: cleanLine(meta.author || sourceLabel, 200),
        excerpt: cleanLine(meta.description, 280),
        body: clip(postBody, MAX_BODY_CHARS),
        ...(meta.picture ? { picture: meta.picture } : {}),
        extra: { network: socialNetwork },
      };
    }

    // 4d. Article vs Other HTML page.
    const article = readArticle(html, finalUrl, { title: meta.title });
    const extractedBody = clip(cleanParagraphs(article.blocks.map(readBlock).filter(Boolean).join('\n\n')), MAX_BODY_CHARS);
    const isArticle = meta.ogType === 'article'
      || meta.ldTypes.some((t) => ARTICLE_LD_TYPES.has(t))
      || meta.hasArticleElement
      || article.words >= MIN_WORDS;
    const sourceLabel = cleanLine(meta.siteName || host, 200) || host;
    const excerpt = cleanLine(meta.description || extractedBody.split('\n')[0] || '', 400);
    return {
      finalUrl,
      itemUrl: finalUrl,
      kind: 'reading',
      detectedType: isArticle ? 'article' : 'other',
      sourceLabel,
      title: cleanLine(callerTitle || meta.title || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
      author: cleanLine(meta.author || sourceLabel, 200),
      excerpt,
      body: extractedBody || cleanParagraphs(meta.description),
      ...(article.picture || meta.picture ? { picture: article.picture || meta.picture } : {}),
      extra: {},
    };
  }

  // 5. Non-HTML / unknown content type (still check known URL patterns first).
  const ytId = youtubeVideoId(finalUrl);
  const socialNetwork = detectSocialNetwork(finalUrl);
  const kind = ytId || isVideoHostUrl(finalUrl) ? 'video' : isPodcastHostUrl(finalUrl) ? 'podcast' : socialNetwork ? 'social' : 'reading';
  const detectedType = kind === 'reading' ? 'other' : kind;
  const plain = mime.startsWith('text/') ? clip(cleanParagraphs(decodeBody(bodyBuf, contentType)), MAX_BODY_CHARS) : '';
  return {
    finalUrl,
    itemUrl: finalUrl,
    kind,
    detectedType,
    sourceLabel: socialNetwork || host,
    title: cleanLine(callerTitle || hostFallbackTitle(finalUrl), MAX_TITLE_CHARS),
    author: socialNetwork || host,
    excerpt: cleanLine(plain.split('\n')[0] || '', 400),
    body: plain,
    ...(socialNetwork ? { extra: { network: socialNetwork } } : { extra: {} }),
  };
}

/** Run async work over `items` with bounded concurrency, preserving order. */
async function mapBounded(items, limit, work) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await work(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Create handlers for saving links from chat and marking items consumed.
 * @param {import('../../contract.mjs').ModuleContext} ctx
 */
export function createSavedLinks(ctx) {
  async function recordConsumedSignal(id, consumed, by) {
    try {
      const res = await ctx.request('POST', '/api/ai/consumed', { id, consumed }, by);
      return Boolean(res?.recorded);
    } catch (err) {
      // If the AI module is not running in a minimal server, still keep the done state.
      if (err?.code === 'unavailable') return false;
      throw err;
    }
  }

  function mergeNote(existingNote, addition) {
    const clean = cleanParagraphs(String(addition || ''));
    if (!clean) return undefined;
    if (!existingNote) return clean.slice(0, MAX_NOTE_CHARS);
    if (existingNote.includes(clean)) return undefined;
    const joined = `${existingNote}\n\n${clean}`;
    return joined.length <= MAX_STORED_NOTE ? joined : undefined;
  }

  /**
   * Save up to 20 links from chat into Saved / Read later (or Done + 'finished' signal when `consumed` is set).
   * @param {{ body: any, by: import('../../contract.mjs').Origin, agent?: import('../../agents/current.mjs').CallingAgent | null, door: import('../../door.mjs').Door }} request
   */
  async function saveLinks({ body, by, agent, door }) {
    if (by === 'person') throw new CounterphaseError('Only an agent can save links through this route.', 'not_allowed');
    if (!isRecord(body) || !Array.isArray(body.links) || body.links.length < 1 || body.links.length > MAX_LINKS) {
      throw invalid(`Send a "links" list of 1 to ${MAX_LINKS} items.`);
    }
    const defaultConsumed = body.consumed;
    if (defaultConsumed !== undefined && !CONSUMED_KINDS.includes(defaultConsumed)) {
      throw invalid('"consumed" must be read, watched or listened.');
    }
    const entries = body.links.map((raw) => {
      if (!isRecord(raw) || typeof raw.url !== 'string') throw invalid('Each link must be an object with a "url".');
      if (raw.title !== undefined && (typeof raw.title !== 'string' || raw.title.length > MAX_TITLE_CHARS)) {
        throw invalid(`"title" must be text of at most ${MAX_TITLE_CHARS} characters.`);
      }
      if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > MAX_NOTE_CHARS)) {
        throw invalid(`"note" must be text of at most ${MAX_NOTE_CHARS} characters.`);
      }
      const consumed = raw.consumed ?? defaultConsumed;
      if (consumed !== undefined && !CONSUMED_KINDS.includes(consumed)) {
        throw invalid('"consumed" must be read, watched or listened.');
      }
      return {
        rawUrl: raw.url,
        title: raw.title ? cleanLine(raw.title, MAX_TITLE_CHARS) : '',
        note: raw.note ? cleanParagraphs(raw.note) : '',
        consumed,
      };
    });

    const addedBy = cleanLine(agent?.name || '', 80) || 'your agent';
    const seenKeys = new Map();
    const prepared = entries.map((entry) => {
      try {
        const cleanUrl = normaliseLinkUrl(entry.rawUrl);
        const key = canonicalLinkKey(cleanUrl);
        if (seenKeys.has(key)) {
          return { ...entry, cleanUrl, key, batchDuplicateOf: seenKeys.get(key) };
        }
        seenKeys.set(key, cleanUrl);
        return { ...entry, cleanUrl, key };
      } catch (err) {
        const reason = err instanceof CounterphaseError ? err.message : 'That is not a valid web address.';
        const redacted = err?.code === 'secret_refused' ? '[redacted]' : cleanLine(entry.rawUrl, 300);
        return { ...entry, failed: true, url: redacted, reason };
      }
    });

    // Fetch only non-failed, non-batch-duplicate links that are not already in Counterphase.
    const fetched = await mapBounded(prepared, MAX_CONCURRENCY, async (entry) => {
      if (entry.failed || entry.batchDuplicateOf) return entry;
      const existing = findExistingByUrl(door, entry.cleanUrl);
      if (existing) return { ...entry, existing };
      try {
        const info = await fetchAndClassifyLink(entry.cleanUrl, { fetchFn: ctx.fetchFn, callerTitle: entry.title, now: ctx.now() });
        return { ...entry, info };
      } catch (err) {
        const reason = err instanceof CounterphaseError ? err.message : 'The link could not be fetched.';
        const url = err?.code === 'secret_refused' ? '[redacted]' : entry.cleanUrl;
        return { ...entry, failed: true, url, reason };
      }
    });

    const results = [];
    for (const entry of fetched) {
      if (entry.failed) {
        results.push({ url: entry.url, status: 'failed', reason: entry.reason });
        continue;
      }

      // Re-check against existing items (covers batch duplicates and post-redirect URLs).
      const lookupUrl = entry.info?.itemUrl || entry.info?.finalUrl || entry.cleanUrl;
      const existing = entry.existing || findExistingByUrl(door, lookupUrl) || findExistingByUrl(door, entry.cleanUrl);
      if (existing) {
        const patch = {};
        if (!existing.state?.saved) patch.saved = true;
        if (entry.consumed) {
          patch.status = 'done';
          patch.read = true;
        }
        const merged = mergeNote(existing.state?.userNote, entry.note);
        if (merged !== undefined) patch.userNote = merged;
        if (Object.keys(patch).length) {
          await door.applyChanges({ changes: [{ id: existing.id, ...patch }] }, { by });
        }
        let signalRecorded = false;
        if (entry.consumed) signalRecorded = await recordConsumedSignal(existing.id, entry.consumed, by);
        results.push({
          url: existing.url || entry.cleanUrl,
          id: existing.id,
          kind: existing.kind || 'reading',
          type: existing.extra?.savedType || (existing.kind === 'reading' || !existing.kind ? 'article' : existing.kind),
          title: cleanLine(existing.title, MAX_TITLE_CHARS),
          status: 'already_there',
          message: 'already in Counterphase',
          ...(entry.consumed ? { consumed: entry.consumed, markedDone: true, signalRecorded } : {}),
        });
        continue;
      }

      const { info } = entry;
      const at = ctx.now();
      const sourceId = savedSourceId(info.itemUrl);
      const externalId = canonicalLinkKey(info.itemUrl) || info.itemUrl;
      const id = itemIdOf(sourceId, externalId);
      await ctx.store.upsertItems(sourceId, [{
        externalId,
        kind: info.kind,
        sourceLabel: info.sourceLabel,
        title: info.title,
        author: info.author,
        excerpt: info.excerpt,
        body: info.body,
        url: info.itemUrl,
        publishedAt: at,
        ...(info.media ? { media: info.media } : {}),
        ...(info.picture ? { picture: info.picture } : {}),
        extra: {
          ...info.extra,
          addedBy,
          addedAt: at,
          savedType: info.detectedType,
        },
      }]);

      const statePatch = {
        id,
        saved: true,
        status: entry.consumed ? 'done' : 'later',
        ...(entry.consumed ? { read: true } : {}),
        ...(entry.note ? { userNote: entry.note } : {}),
      };
      const { ignored } = await door.applyChanges({ changes: [statePatch] }, { by });
      if (ignored.includes(id)) {
        results.push({ url: info.itemUrl, status: 'failed', reason: 'That part of Counterphase is turned off.' });
        continue;
      }

      let signalRecorded = false;
      if (entry.consumed) signalRecorded = await recordConsumedSignal(id, entry.consumed, by);
      results.push({
        url: info.itemUrl,
        id,
        kind: info.kind,
        type: info.detectedType,
        title: cleanLine(info.title, MAX_TITLE_CHARS),
        status: 'saved',
        addedBy,
        addedAt: at,
        ...(entry.consumed ? { consumed: entry.consumed, markedDone: true, signalRecorded } : {}),
      });
    }

    return { ok: true, results };
  }

  /**
   * Mark existing items (by id and/or URL) as done and record the 'finished' (+2) learning signal.
   * @param {{ body: any, by: import('../../contract.mjs').Origin, door: import('../../door.mjs').Door }} request
   */
  async function markConsumed({ body, by, door }) {
    if (by === 'person') throw new CounterphaseError('Only an agent can mark items consumed through this route.', 'not_allowed');
    if (!isRecord(body)) throw invalid('Expected a JSON object.');
    const { ids = [], urls = [], consumed } = body;
    if (!CONSUMED_KINDS.includes(consumed)) throw invalid('"consumed" must be read, watched or listened.');
    if (!Array.isArray(ids) || !Array.isArray(urls)) throw invalid('"ids" and "urls" must be lists.');
    const total = ids.length + urls.length;
    if (total < 1 || total > MAX_LINKS) throw invalid(`Send 1 to ${MAX_LINKS} ids or urls in total.`);
    if (!ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 100)) throw invalid('Each id must be text.');
    if (!urls.every((url) => typeof url === 'string' && url.length > 0 && url.length <= 2000)) throw invalid('Each url must be text.');

    const results = [];
    const handled = new Set();

    const finishItem = async (item, ref) => {
      if (!item) {
        results.push({ ref, status: 'not_found', reason: 'That item isn’t in Counterphase or is private.' });
        return;
      }
      if (handled.has(item.id)) return;
      handled.add(item.id);
      await door.applyChanges({ changes: [{ id: item.id, status: 'done', read: true }] }, { by });
      const signalRecorded = await recordConsumedSignal(item.id, consumed, by);
      results.push({
        id: item.id,
        ...(item.url ? { url: item.url } : {}),
        kind: item.kind || 'reading',
        title: cleanLine(item.title, MAX_TITLE_CHARS),
        status: 'done',
        consumed,
        signalRecorded,
      });
    };

    for (const id of [...new Set(ids)]) {
      await finishItem(door.getItem(id), id);
    }
    for (const rawUrl of urls) {
      let cleanUrl;
      try {
        cleanUrl = normaliseLinkUrl(rawUrl);
      } catch (err) {
        const reason = err instanceof CounterphaseError ? err.message : 'That is not a valid web address.';
        const ref = err?.code === 'secret_refused' ? '[redacted]' : cleanLine(rawUrl, 300);
        results.push({ ref, status: 'failed', reason });
        continue;
      }
      await finishItem(findExistingByUrl(door, cleanUrl), cleanUrl);
    }

    return { ok: true, results };
  }

  return { saveLinks, markConsumed };
}
