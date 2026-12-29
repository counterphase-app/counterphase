/** The newest titles of sources that the person is choosing from, so that they see what their first Brief could have. Nothing is saved. */
import { FEED_ACCEPT, FEED_LIMITS } from '../../feed-finder.mjs';
import { parseFeed } from '../../feed-parser.mjs';

const KEEP_MS = 10 * 60_000;
const PER_SOURCE = 3;
const AT_ONCE = 6;
const TIMEOUT_MS = 12_000;

/** @param {Pick<import('../../contract.mjs').ModuleContext, 'fetchFn' | 'now'>} ctx */
export function createNewest({ fetchFn, now }) {
  const abort = new AbortController();
  /** @type {Map<string, { at: number, titles: Promise<{ title: string, at: number }[] | null> }>} */
  const known = new Map();

  async function fetchTitles(url) {
    try {
      const answer = await fetchFn(url, { headers: { Accept: FEED_ACCEPT }, ...FEED_LIMITS, timeoutMs: TIMEOUT_MS, signal: abort.signal });
      if (answer.status !== 200) return null;
      const { entries } = parseFeed(answer.body, { contentType: String(answer.headers['content-type'] || ''), url: answer.url, now: now() });
      return entries.map(({ title, publishedAt }) => ({ title, at: publishedAt })).sort((a, b) => b.at - a.at).slice(0, PER_SOURCE);
    } catch {
      return null;
    }
  }

  function ask(url) {
    const before = known.get(url);
    if (before && now() - before.at < KEEP_MS) return before.titles;
    const titles = fetchTitles(url);
    known.set(url, { at: now(), titles });
    // One that failed is tried again the next time.
    void titles.then((found) => !found && known.delete(url));
    return titles;
  }

  return {
    /** By address. Null for a source that does not answer now. @param {string[]} urls */
    async of(urls) {
      const queue = [...new Set(urls)];
      const found = {};
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        while (queue.length) {
          const url = queue.shift();
          found[url] = await ask(url);
        }
      }));
      return found;
    },
    stop: () => abort.abort(),
  };
}
