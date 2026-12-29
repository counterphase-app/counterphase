/** Turn a feed or website address into a checked feed. */
import { CounterphaseError } from './errors.mjs';
import { decodeBody, discoverFeedLinks, parseFeed } from './feed-parser.mjs';
import { mostlyKind } from './item-modules.mjs';
import { safeFetch } from './safe-fetch.mjs';

export const FEED_ACCEPT =
  'application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, text/html;q=0.7, */*;q=0.1';
/** Daily podcasts list every episode with its show notes. 20 MB is not rare. */
export const FEED_LIMITS = Object.freeze({ maxBytes: 32 * 1024 * 1024, timeoutMs: 45_000 });
const COMMON_PATHS = ['/feed', '/rss.xml', '/atom.xml', '/feed.xml', '/index.xml'];

/**
 * @param {string} input
 * @param {{ fetchFn?: typeof safeFetch }} [options]
 * @returns {Promise<{ url: string, title: string, siteUrl?: string, kind?: 'podcast' | 'video' }>}   `kind` when most entries have it
 */
export async function findFeed(input, { fetchFn = safeFetch } = {}) {
  const trimmed = input.trim();
  const address = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const page = await load(address, fetchFn);
  let isEmpty = false;
  const empty = () => { isEmpty = true; };
  const direct = tryParse(page, empty);
  if (direct) return direct;

  const html = decodeBody(page.body, String(page.headers['content-type'] || ''));
  const candidates = discoverFeedLinks(html, page.url);
  if (!candidates.length) candidates.push(...COMMON_PATHS.map((path) => new URL(path, page.url).href));
  for (const candidate of candidates) {
    try {
      const feed = tryParse(await load(candidate, fetchFn), empty);
      if (feed) return feed;
    } catch {
      // Try the next advertised address.
    }
  }
  if (isEmpty) throw new CounterphaseError('That feed has nothing in it yet. Add it again once it has.', 'empty_feed');
  throw new CounterphaseError('No feed was found on that site.', 'no_feed_found');
}

async function load(url, fetchFn) {
  const result = await fetchFn(url, { headers: { Accept: FEED_ACCEPT }, ...FEED_LIMITS });
  if (result.status !== 200) throw new CounterphaseError(`The site answered with HTTP ${result.status}.`, 'http_status');
  return result;
}

function tryParse(page, onEmpty) {
  try {
    const parsed = parseFeed(page.body, { contentType: String(page.headers['content-type'] || ''), url: page.url });
    if (!parsed.entries.length) { onEmpty(); return null; }
    const kind = mostlyKind(parsed.entries);
    return { url: page.url, title: parsed.title, ...(parsed.siteUrl ? { siteUrl: parsed.siteUrl } : {}), ...(kind ? { kind } : {}) };
  } catch {
    return null;
  }
}
