/**
 * RSS 2.0 (and RSS 1.0 / 0.9x), Atom and JSON Feed parsing for untrusted documents.
 *
 * The XML reader never loads a DTD and refuses documents that declare one internally, so entity
 * expansion attacks have nothing to expand. Output is plain text and http/https links only.
 */
import { isSocialPostAddress, videoService } from '../src/shared/itemType.js';
import { CounterphaseError } from './errors.mjs';
import { pictureOf } from './feed-pictures.mjs';
import { publisherTranscript } from './modules/sources/transcript-metadata.mjs';
import { assertFetchableUrl } from './safe-fetch.mjs';
import {
  cleanLine, cleanParagraphs, clip, decodeEntities, htmlToText, parseAttributes, safeHttpUrl, tagEnd,
} from './text.mjs';
import { isAggregatorLink, isWallAddress } from './walls.mjs';

export const MAX_ENTRIES = 100;
export const MAX_BODY_CHARS = 12_000;
const MAX_NODES = 200_000;
const MAX_DEPTH = 100;
const MAX_CHAPTERS = 200;
const MAX_DURATION_SEC = 48 * 3600;

/**
 * @typedef {Object} FeedEntry
 * @property {string} guid          Publisher's identifier, or '' when missing
 * @property {string} [url]
 * @property {string} title
 * @property {string} author
 * @property {string} excerpt
 * @property {string} body
 * @property {number | null} publishedAt
 * @property {'podcast' | 'video'} [kind]    Missing for ordinary articles
 * @property {import('./contract.mjs').ItemMedia} [media]
 * @property {string} [picture]              Its address. Only the server ever asks for it
 *
 * @typedef {{ title: string, siteUrl?: string, entries: FeedEntry[] }} ParsedFeed
 */

/**
 * @param {Buffer} body
 * @param {{ contentType?: string, url: string, now?: number }} options
 * @returns {ParsedFeed}
 */
export function parseFeed(body, { contentType = '', url, now = Date.now() }) {
  const text = decodeBody(body, contentType);
  const start = text.trimStart();
  if (start.startsWith('{')) return parseJsonFeed(start, url, now);
  if (!start.startsWith('<')) throw notAFeed();
  const root = parseXml(start);
  const name = localName(root.name);
  if (name === 'rss' || name === 'RDF') return parseRss(root, url, now);
  if (name === 'feed') return parseAtom(root, url, now);
  throw notAFeed();
}

function notAFeed() {
  return new CounterphaseError('That address does not contain a feed.', 'not_a_feed');
}

function badFeed(message) {
  return new CounterphaseError(message, 'bad_feed');
}

export function decodeBody(body, contentType = '') {
  let label = /charset\s*=\s*["']?([\w.:-]{2,40})/i.exec(contentType)?.[1];
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) label = 'utf-8';
  else if (body[0] === 0xff && body[1] === 0xfe) label = 'utf-16le';
  else if (body[0] === 0xfe && body[1] === 0xff) label = 'utf-16be';
  if (!label) {
    const head = body.subarray(0, 1024).toString('latin1');
    label = /^\s*<\?xml[^>]{0,200}encoding\s*=\s*["']([\w.:-]{2,40})["']/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(label || 'utf-8').decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

// --- XML ---

/** @typedef {{ name: string, attrs: Record<string, string>, children: Array<XmlNode | string> }} XmlNode */

/**
 * Small non-validating reader. A cut-off document keeps the entries that were complete.
 * @param {string} source
 * @returns {XmlNode}
 */
export function parseXml(source) {
  const holder = { name: '', attrs: {}, children: [] };
  const stack = [holder];
  let nodes = 0;
  let pos = 0;
  const addText = (value) => {
    if (value) stack.at(-1).children.push(value);
  };
  while (pos < source.length) {
    const open = source.indexOf('<', pos);
    if (open === -1) {
      if (stack.length > 1) addText(decodeEntities(source.slice(pos)));
      break;
    }
    if (open > pos && stack.length > 1) addText(decodeEntities(source.slice(pos, open)));
    if (source.startsWith('<![CDATA[', open)) {
      const end = source.indexOf(']]>', open + 9);
      if (end === -1) break;
      if (stack.length > 1) addText(source.slice(open + 9, end));
      pos = end + 3;
    } else if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      if (end === -1) break;
      pos = end + 3;
    } else if (source.startsWith('<?', open)) {
      const end = source.indexOf('?>', open + 2);
      if (end === -1) break;
      pos = end + 2;
    } else if (source[open + 1] === '!') {
      const end = source.indexOf('>', open);
      if (end === -1) break;
      const declaration = source.slice(open, end);
      if (declaration.includes('[') || !/^<!doctype\s/i.test(declaration)) {
        throw badFeed('The feed declares its own XML entities, which is refused for safety.');
      }
      if (/^<!doctype\s+html/i.test(declaration)) throw notAFeed();
      pos = end + 1;
    } else {
      const end = tagEnd(source, open + 1);
      if (end === -1) break;
      const raw = source.slice(open + 1, end);
      pos = end + 1;
      if (raw.startsWith('/')) {
        const name = raw.slice(1).trim();
        // Close the nearest matching element. An unmatched end tag is ignored.
        for (let i = stack.length - 1; i > 0; i -= 1) {
          if (stack[i].name === name) {
            stack.length = i;
            break;
          }
        }
        continue;
      }
      const name = /^[A-Za-z_][\w.:-]{0,99}/.exec(raw)?.[0];
      if (!name) throw badFeed('The feed is not valid XML.');
      if ((nodes += 1) > MAX_NODES) throw badFeed('The feed has too many elements.');
      const selfClosing = raw.endsWith('/');
      const node = { name, attrs: parseAttributes(raw.slice(name.length, selfClosing ? -1 : undefined)), children: [] };
      stack.at(-1).children.push(node);
      if (!selfClosing) {
        if (stack.length >= MAX_DEPTH) throw badFeed('The feed is nested too deeply.');
        stack.push(node);
      }
    }
  }
  const root = holder.children.find((child) => typeof child === 'object');
  if (!root) throw notAFeed();
  return root;
}

function localName(name) {
  return name.slice(name.indexOf(':') + 1);
}

function elements(node, ...names) {
  return node.children.filter((child) => typeof child === 'object' && names.includes(child.name));
}

/** First non-empty element among the names, in order of preference. */
function pick(node, ...names) {
  for (const name of names) {
    const found = elements(node, name).find((child) => textOf(child).trim());
    if (found) return found;
  }
  return null;
}

/** Many podcasts write plain-text notes with one chapter or paragraph per line: keep those lines; HTML goes through htmlToText. */
function notesText(text) {
  return /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/i.test(text) ? htmlToText(text) : cleanParagraphs(decodeEntities(text));
}

function textOf(node) {
  if (!node) return '';
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
}

/**
 * The publisher's own address of a story that an aggregator lists, when the entry itself carries it: a link in its HTML to
 * the publisher that `<source>` names, or one whose words are the headline. Otherwise the aggregator's link stays.
 * Nothing is asked of the aggregator, and its link is not decoded.
 */
function directLink(address, { html, title, source, name }) {
  if (!isAggregatorLink(address)) return address;
  const bare = (text) => cleanLine(text, 300).toLowerCase();
  const suffix = name ? ` - ${bare(name)}` : '';
  const headline = suffix && bare(title).endsWith(suffix) ? bare(title).slice(0, -suffix.length) : bare(title);
  const links = html.flatMap((text) => [...text.matchAll(/<a\s([^>]{1,4000})>([\s\S]{0,2000}?)<\/a>/gi)])
    .map(([, attrs, words]) => ({ url: safeHttpUrl(parseAttributes(attrs).href), words: bare(htmlToText(words)) }))
    .filter(({ url }) => url && new URL(url).pathname !== '/' && !isAggregatorLink(url) && !isWallAddress(url));
  const named = links.find(({ words }) => words && [headline, bare(title)].includes(words));
  const own = new Set(links.filter(({ url }) => source && sameHost(url, source)).map(({ url }) => url));
  return named?.url || (own.size === 1 ? [...own][0] : address);
}

/** XHTML content arrives as parsed elements. Block elements still need to separate paragraphs. */
function xhtmlToText(node) {
  const walk = (current) =>
    current.children
      .map((child) => {
        if (typeof child === 'string') return child.replace(/\s+/g, ' ');
        const name = localName(child.name).toLowerCase();
        if (name === 'script' || name === 'style') return '';
        if (name === 'br') return '\n';
        const inner = walk(child);
        return /^(p|div|h[1-6]|li|blockquote|pre|ul|ol|table|tr)$/.test(name) ? `\n\n${inner}\n\n` : inner;
      })
      .join('');
  return cleanParagraphs(walk(node));
}

// --- Formats ---

function parseRss(root, url, now) {
  const channel = elements(root, 'channel')[0];
  if (!channel) throw badFeed('The feed has no channel.');
  // RSS 1.0 puts items beside the channel.
  const items = [...elements(channel, 'item'), ...elements(root, 'item')];
  const siteUrl = safeHttpUrl(textOf(pick(channel, 'link')), url);
  const base = siteUrl || url;
  const channelImage = elements(channel, 'image')[0];
  const showPicture = pictureOf(channel, [], base, { cover: true }) || (channelImage && safeHttpUrl(textOf(pick(channelImage, 'url')), base));
  return finish({
    title: htmlToText(textOf(pick(channel, 'title'))),
    siteUrl,
    entries: items.slice(0, MAX_ENTRIES).map((item) => {
      const guidNode = pick(item, 'guid');
      const guid = textOf(guidNode).trim() || item.attrs['rdf:about'] || '';
      const permalink = guidNode && guidNode.attrs.ispermalink !== 'false' && /^https?:/i.test(guid) ? guid : '';
      const summary = notesText(textOf(pick(item, 'description', 'itunes:summary')));
      const content = notesText(textOf(pick(item, 'content:encoded')));
      const itemUrl = safeHttpUrl(textOf(pick(item, 'link')) || permalink, base);
      const enclosures = elements(item, 'enclosure').map(({ attrs }) => ({ url: attrs.url, type: attrs.type, bytes: attrs.length }));
      const hasAudio = hasAudioEnclosure(enclosures);
      const sourceNode = elements(item, 'source')[0];
      const sourceUrl = safeHttpUrl(sourceNode?.attrs.url, base);
      const sourceText = cleanLine(textOf(sourceNode), 100);
      const isPhotoCredit = /^(?:©|\(c\)|copyright\b|photo\b|credit\b)/i.test(sourceText)
        || /\.(?:jpe?g|png|gif|webp|avif|svg)(?:$|\?)/i.test(sourceUrl || '');
      return {
        guid,
        publisher: isPhotoCredit ? undefined : sourceUrl,
        publisherName: isPhotoCredit ? '' : sourceText,
        url: directLink(itemUrl, {
          html: [textOf(pick(item, 'description')), textOf(pick(item, 'content:encoded'))],
          title: htmlToText(textOf(pick(item, 'title'))), source: isPhotoCredit ? '' : sourceUrl, name: sourceText,
        }),
        title: htmlToText(textOf(pick(item, 'title'))),
        author: htmlToText(textOf(pick(item, 'dc:creator', 'author', 'itunes:author'))),
        summary,
        content,
        date: textOf(pick(item, 'pubDate', 'dc:date', 'atom:updated')),
        enclosures,
        duration: textOf(pick(item, 'itunes:duration')),
        transcriptLinks: transcriptLinks(item, root, channel),
        chapters: inlineChapters(item),
        chaptersUrl: elements(item, 'podcast:chapters')[0]?.attrs.url,
        picture: pictureOf(item, [textOf(pick(item, 'content:encoded')), textOf(pick(item, 'description'))], base, {
          cover: hasAudio, widest: Boolean(videoService(itemUrl)) || enclosures.some(({ type }) => /^video\//i.test(type || '')),
        }),
        showPicture,
      };
    }),
  }, url, now);
}

function parseAtom(root, url, now) {
  const prefix = root.name.includes(':') ? `${root.name.split(':')[0]}:` : '';
  const get = (node, ...names) => pick(node, ...names.map((name) => prefix + name));
  const linkOf = (node) => {
    const links = elements(node, `${prefix}link`);
    return (links.find((link) => (link.attrs.rel || 'alternate') === 'alternate') || {}).attrs?.href;
  };
  const siteUrl = safeHttpUrl(linkOf(root), url);
  const feedAuthor = get(root, 'author');
  return finish({
    title: atomText(get(root, 'title')),
    siteUrl,
    entries: elements(root, `${prefix}entry`).slice(0, MAX_ENTRIES).map((entry) => {
      const author = get(entry, 'author') || feedAuthor;
      return {
        guid: textOf(get(entry, 'id')).trim(),
        url: safeHttpUrl(linkOf(entry), siteUrl || url),
        title: atomText(get(entry, 'title')),
        author: author ? textOf(get(author, 'name')) : '',
        summary: atomText(get(entry, 'summary')) || atomText(pick(elements(entry, 'media:group')[0] || entry, 'media:description')),
        content: atomText(get(entry, 'content')),
        date: textOf(get(entry, 'published', 'updated')),
        enclosures: elements(entry, `${prefix}link`)
          .filter(({ attrs }) => attrs.rel === 'enclosure')
          .map(({ attrs }) => ({ url: attrs.href, type: attrs.type, bytes: attrs.length })),
        duration: textOf(pick(entry, 'itunes:duration')),
        transcriptLinks: transcriptLinks(entry, root),
        chapters: inlineChapters(entry),
        chaptersUrl: elements(entry, 'podcast:chapters')[0]?.attrs.url,
        isVideo: Boolean(pick(entry, 'yt:videoId')),
        showPicture: safeHttpUrl(textOf(get(root, 'logo')), siteUrl || url),
        picture: pictureOf(entry, [textOf(get(entry, 'content')), textOf(get(entry, 'summary'))], siteUrl || url, { widest: Boolean(pick(entry, 'yt:videoId')) }),
      };
    }),
  }, url, now);
}

function atomText(node) {
  if (!node) return '';
  const type = (node.attrs.type || 'text').toLowerCase();
  if (type === 'xhtml') return xhtmlToText(node);
  return ['text', 'text/plain', 'plain'].includes(type) ? cleanParagraphs(textOf(node)) : htmlToText(textOf(node));
}

function parseJsonFeed(text, url, now) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw badFeed('The feed is not valid JSON.');
  }
  if (typeof doc?.version !== 'string' || !/^https?:\/\/(www\.)?jsonfeed\.org\/version\//.test(doc.version)) {
    throw notAFeed();
  }
  const str = (value) => (typeof value === 'string' ? value : '');
  const authorOf = (node) => str(node?.authors?.[0]?.name) || str(node?.author?.name);
  const siteUrl = safeHttpUrl(str(doc.home_page_url), url);
  const items = Array.isArray(doc.items) ? doc.items.filter((item) => item && typeof item === 'object') : [];
  return finish({
    title: str(doc.title),
    siteUrl,
    entries: items.slice(0, MAX_ENTRIES).map((item) => ({
      guid: typeof item.id === 'number' ? String(item.id) : str(item.id),
      url: safeHttpUrl(str(item.url) || str(item.external_url), siteUrl || url),
      title: str(item.title),
      author: authorOf(item) || authorOf(doc),
      summary: cleanParagraphs(str(item.summary)),
      content: item.content_html ? htmlToText(str(item.content_html)) : cleanParagraphs(str(item.content_text)),
      date: str(item.date_published) || str(item.date_modified),
      picture: safeHttpUrl(str(item.image) || str(item.banner_image), siteUrl || url) || pictureOf(null, [str(item.content_html)], siteUrl || url),
      enclosures: (Array.isArray(item.attachments) ? item.attachments : [])
        .filter((file) => file && typeof file === 'object')
        .map((file) => ({ url: str(file.url), type: str(file.mime_type), bytes: file.size_in_bytes, duration: file.duration_in_seconds })),
    })),
  }, url, now);
}

function finish({ title, siteUrl, entries }, url, now) {
  return {
    title: cleanLine(title, 100) || new URL(url).hostname,
    ...(siteUrl ? { siteUrl } : {}),
    entries: entries
      .map((entry) => {
        const longest = entry.content.length >= entry.summary.length ? entry.content : entry.summary;
        const excerpt = cleanLine(entry.summary || entry.content, 280);
        const { kind, media } = mediaOf(entry, url);
        const picture = entry.picture || (kind === 'podcast' ? entry.showPicture : kind === 'video' ? youtubeThumbnail(entry.url) : undefined);
        const extra = {
          ...(kind === 'video' && entry.showPicture ? { avatar: entry.showPicture } : {}),
          ...(kind === 'video' && !entry.isVideo && !media ? { linkedVideo: true } : {}),
        };
        return {
          guid: cleanLine(entry.guid, 1000),
          ...(entry.url ? { url: entry.url } : {}),
          ...(entry.publisher ? { publisher: entry.publisher } : {}),
          ...(entry.publisherName ? { publisherName: entry.publisherName } : {}),
          title: cleanLine(entry.title, 300) || cleanLine(excerpt, 100),
          author: cleanLine(entry.author, 100),
          excerpt,
          ...(entry.content && !kind && entry.content === longest ? { storyBody: true } : {}),
          body: clip(longest, MAX_BODY_CHARS) || (kind ? EMPTY_BODY[kind] || '' : ''),
          publishedAt: parseDate(entry.date, now),
          ...(kind ? { kind } : {}),
          ...(media ? { media } : {}),
          ...(picture ? { picture } : {}),
          ...(Object.keys(extra).length ? { extra } : {}),
        };
      })
      .filter((entry) => entry.title),
  };
}

function parseDate(value, now) {
  const ms = Date.parse(String(value).trim().slice(0, 60));
  if (!Number.isFinite(ms) || ms < Date.UTC(1990, 0, 1)) return null;
  // A wrong clock at the publisher must not pin an item to the top.
  return Math.min(ms, now);
}

// --- Audio and video ---

function sameHost(a, b) {
  try {
    return new URL(a).hostname.replace(/^www\./, '').toLowerCase() === new URL(b).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return false;
  }
}

const EMPTY_BODY = { podcast: 'This episode has no show notes.', video: 'This video has no description.' };
const AUDIO_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg' };
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function hasAudioEnclosure(enclosures) {
  return (enclosures || []).some((file) => {
    const url = secureMediaUrl(file.url);
    if (!url) return false;
    const declared = /^audio\/[\w.+-]{1,60}$/i.test(String(file.type || '').trim());
    const extension = /\.([a-z0-9]{3,4})$/i.exec(new URL(url).pathname)?.[1].toLowerCase();
    return declared || Boolean(AUDIO_TYPES[extension]);
  });
}

function youtubeThumbnail(address) {
  if (!address) return undefined;
  try {
    const { hostname, pathname, searchParams } = new URL(address);
    let id = '';
    if (/(^|\.)youtube\.com$/.test(hostname)) {
      id = searchParams.get('v') || /^\/(?:shorts|live|embed)\/([^/?#]+)/.exec(pathname)?.[1] || '';
    } else if (hostname === 'youtu.be') {
      id = pathname.slice(1).split('/')[0];
    }
    return YOUTUBE_ID_RE.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined;
  } catch {
    return undefined;
  }
}

/** The page may only play https, so an http file is tried over https. */
function secureMediaUrl(value) {
  const url = safeHttpUrl(value);
  try {
    // A feed must not point the browser at this computer or the home network.
    return url && assertFetchableUrl(url.replace(/^http:/, 'https:')).href;
  } catch {
    return undefined;
  }
}

function mediaOf(entry, feedUrl) {
  let video;
  for (const file of entry.enclosures || []) {
    const url = secureMediaUrl(file.url);
    if (!url) continue;
    const extension = /\.([a-z0-9]{3,4})$/i.exec(new URL(url).pathname)?.[1].toLowerCase();
    const declared = /^(audio|video)\/[\w.+-]{1,60}$/i.exec(String(file.type || '').trim())?.[0].toLowerCase();
    const mimeType = declared || AUDIO_TYPES[extension];
    if (!mimeType) continue;
    const durationSec = parseDuration(file.duration) || parseDuration(entry.duration);
    if (mimeType.startsWith('video/')) {
      video ||= { url, mimeType, ...(durationSec ? { durationSec } : {}) };
      continue;
    }
    const watchUrl = videoService(entry.url) ? secureMediaUrl(entry.url) : secureMediaUrl(
      entry.enclosures.find(({ type }) => /^video\//i.test(type || '') && String(type).trim())?.url,
    );
    const transcript = publisherTranscript(entry.transcriptLinks, feedUrl, url, durationSec);
    const bytes = Number(file.bytes);
    const chaptersUrl = secureMediaUrl(entry.chaptersUrl);
    return {
      kind: 'podcast',
      media: {
        url,
        mimeType,
        ...(durationSec ? { durationSec } : {}),
        ...(watchUrl ? { watchUrl } : {}),
        ...(Number.isSafeInteger(bytes) && bytes > 0 ? { bytes } : {}),
        ...(entry.chapters?.length ? { chapters: entry.chapters } : {}),
        ...(chaptersUrl ? { chaptersUrl } : {}),
        ...(transcript ? { transcript } : {}),
      },
    };
  }
  if (video) return { kind: 'video', media: video };
  if (entry.isVideo || videoService(entry.url)) return { kind: 'video' };
  return isSocialPostAddress(entry.url) && sameHost(entry.url, feedUrl) ? { kind: 'social' } : {};
}

/** Seconds from "3723", "62:03" or "1:02:03", or 0. */
export function parseDuration(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}(?::\d{1,2}){0,2}(?:\.\d{1,6})?$/.test(text)) return 0;
  const seconds = Math.round(text.split(':').reduce((total, part) => total * 60 + Number(part), 0));
  return seconds <= MAX_DURATION_SEC ? seconds : 0;
}

function transcriptLinks(episode, ...parents) {
  const links = [];
  for (const child of episode.children) {
    if (typeof child !== 'object' || localName(child.name) !== 'transcript') continue;
    const [prefix] = child.name.includes(':') ? child.name.split(':') : [''];
    const key = prefix ? `xmlns:${prefix}` : 'xmlns';
    const namespace = [child, episode, ...parents.toReversed()].find(({ attrs }) => Object.hasOwn(attrs, key))?.attrs[key];
    if (namespace === 'https://podcastindex.org/namespace/1.0' || (namespace === undefined && prefix === 'podcast')) {
      links.push(child.attrs);
    }
  }
  return links;
}

/** Podlove Simple Chapters, written into the feed itself. */
function inlineChapters(item) {
  const list = elements(item, 'psc:chapters')[0];
  return list ? cleanChapters(elements(list, 'psc:chapter').map(({ attrs }) => ({
    startSec: chapterStart(attrs.start),
    title: attrs.title,
  }))) : [];
}

function chapterStart(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}(?::[0-5]?\d){0,2}(?:\.\d{1,6})?$/.test(text)) return NaN;
  return Math.round(text.split(':').reduce((total, part) => total * 60 + Number(part), 0));
}

/** A Podcasting 2.0 chapters file. */
export function parseChaptersJson(body) {
  let doc;
  try {
    doc = JSON.parse(decodeBody(body));
  } catch {
    return [];
  }
  if (!Array.isArray(doc?.chapters)) return [];
  return cleanChapters(doc.chapters.filter((chapter) => chapter && chapter.toc !== false).map(({ startTime, title }) => {
    const seconds = typeof startTime === 'number' || (typeof startTime === 'string' && startTime.trim()) ? Number(startTime) : NaN;
    return { startSec: seconds >= 0 ? Math.floor(seconds) : NaN, title };
  }));
}

function cleanChapters(chapters) {
  return chapters
    .slice(0, MAX_CHAPTERS)
    .map(({ startSec, title }) => ({ startSec, title: typeof title === 'string' ? cleanLine(title, 160) : '' }))
    .filter(({ startSec, title }) => title && startSec >= 0 && startSec <= MAX_DURATION_SEC)
    .sort((a, b) => a.startSec - b.startSec);
}

// --- Autodiscovery ---

const FEED_TYPES = new Set(['application/rss+xml', 'application/atom+xml', 'application/feed+json', 'application/json']);

/**
 * Feed addresses advertised by a web page through <link rel="alternate">.
 * @param {string} html
 * @param {string} baseUrl
 * @returns {string[]}
 */
export function discoverFeedLinks(html, baseUrl) {
  const found = [];
  const lower = html.toLowerCase();
  let pos = 0;
  while (found.length < 5) {
    const open = lower.indexOf('<link', pos);
    if (open === -1) break;
    const end = tagEnd(html, open + 5);
    if (end === -1) break;
    pos = end + 1;
    const attrs = parseAttributes(html.slice(open + 5, end));
    const rels = (attrs.rel || '').toLowerCase().split(/\s+/);
    if (!rels.includes('alternate') || !FEED_TYPES.has((attrs.type || '').toLowerCase().split(';')[0].trim())) continue;
    // WordPress advertises comment feeds and its JSON API beside the real feed.
    if (/\bcomments?\b/i.test(attrs.title || '') || /\/wp-json\//.test(attrs.href || '')) continue;
    const href = safeHttpUrl(attrs.href, baseUrl);
    if (href && !found.includes(href)) found.push(href);
  }
  return found;
}
