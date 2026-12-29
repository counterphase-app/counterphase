/** Background feed refresh. One broken feed never holds up or hides the others. */
import { setTimeout as delay } from 'node:timers/promises';
import { isMachineIdle } from './idle.mjs';
import { FEED_ACCEPT, FEED_LIMITS } from './feed-finder.mjs';
import { parseFeed } from './feed-parser.mjs';
import { isPublication, moduleForFeed, mostlyKind } from './item-modules.mjs';
import { safeFetch } from './safe-fetch.mjs';
import { afterFailure, isNetworkError } from './source-checks.mjs';

export const REFRESH_INTERVAL_MS = 30 * 60_000;
export const MIN_MANUAL_INTERVAL_MS = 60_000;
const MAX_BACKOFF_MS = 24 * 60 * 60_000;
const CONCURRENCY = 4;
const MIN_ADAPTIVE_INTERVAL_MS = 5 * 60_000;
const HOST_GAP_MS = 1000;
const REQUEST_GAP_MS = 250;

/**
 * @param {{
 *   store: Awaited<ReturnType<typeof import('./feed-store.mjs').openFeedStore>>,
 *   getFeeds: () => Promise<import('./config.mjs').FeedConfig[]>,
 *   fetchFn?: typeof safeFetch, now?: () => number, intervalMs?: number, tickMs?: number,
 *   onError?: (err: Error) => void, awakeSince?: () => number, isIdle?: () => boolean | Promise<boolean>,
 * }} options
 */
export function createRefresher({
  store, getFeeds, fetchFn = safeFetch, now = Date.now, intervalMs = REFRESH_INTERVAL_MS, tickMs = 60_000, onError = () => {}, awakeSince = () => 0, isIdle = isMachineIdle,
}) {
  const abort = new AbortController();
  let running = null;
  let rerunManual = false;
  let isManual = false;
  let timer = null;
  let nextRequestAt = 0;
  const lastRequestByHost = new Map();

  async function refreshFeed(feed) {
    const previous = store.getFeedStatus(feed.url) || {};
    const startedAt = now();
    try {
      const headers = { Accept: FEED_ACCEPT };
      const forceReparse = Boolean(store.hasPodcastWithoutMedia?.(feed.url));
      if (!forceReparse && previous.etag) headers['If-None-Match'] = previous.etag;
      if (!forceReparse && previous.lastModified) headers['If-Modified-Since'] = previous.lastModified;
      const result = await fetchFn(feed.url, { headers, signal: abort.signal, ...FEED_LIMITS });
      const at = now();
      // It can have been removed or switched off while the answer was on its way.
      if (abort.signal.aborted || !(await isEnabled(feed.url))) return;
      if (result.status !== 200 && result.status !== 304) {
        throw Object.assign(new Error(`The site answered with HTTP ${result.status}.`), {
          safe: true,
          retryAt: retryAfter(result.headers['retry-after'], at),
        });
      }
      const parsed = result.status === 200
        ? parseFeed(result.body, { contentType: headerValue(result.headers['content-type']), url: result.url, now: at })
        : null;
      const activity = parsed ? publicationActivity(parsed.entries) : previous.activity ?? null;
      const cache = cacheTiming(result.headers, at, parsed ? 0 : previous.cacheLifetimeMs);
      const status = {
        activity,
        ...cache,
        lastAttemptAt: startedAt,
        lastSuccessAt: at,
        nextAttemptAt: Math.max(at + pollInterval(activity, at, intervalMs), cache.cacheUntil),
        failures: 0,
        retryUntil: 0,
        error: null,
        isEarly: false,
        isNetwork: false,
      };
      if (!parsed) {
        await store.recordFetch(feed.url, null, {
          ...status,
          etag: headerValue(result.headers.etag) || previous.etag,
          lastModified: headerValue(result.headers['last-modified']) || previous.lastModified,
        });
        return;
      }
      const declaredModule = feed.module || previous.module;
      const inferredModule = moduleForFeed(feed.url, mostlyKind(parsed.entries));
      const feedModule = declaredModule === 'podcasts' && parsed.entries.length > 0
        && (isPublication(parsed.entries) || !parsed.entries.some(({ kind }) => kind === 'podcast'))
        ? inferredModule
        : declaredModule || inferredModule;
      await store.recordFetch(feed.url, parsed.entries, {
        // Also for a feed that was added before feeds had one. A feed keeps its module when its entries change,
        // unless it was added as a podcast and most of its entries are articles.
        module: feedModule,
        ...status,
        etag: headerValue(result.headers.etag),
        lastModified: headerValue(result.headers['last-modified']),
      });
    } catch (err) {
      // Stopping the server is not a feed failure.
      if (abort.signal.aborted) return;
      if (err.code === 'storage_write') throw err;
      if (!(await isEnabled(feed.url))) return;
      const at = now();
      const failure = afterFailure(previous, {
        at,
        awakeSince: awakeSince(),
        isNetwork: isNetworkError(err),
        error: err.safe || err.name === 'CounterphaseError' ? err.message : 'Couldn’t refresh this feed. Try again from Sources.',
        delayOf: (failures) => Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** Math.min(failures - 1, 6)),
      });
      await store.recordFetch(feed.url, null, {
        ...failure,
        lastAttemptAt: startedAt,
        retryUntil: err.retryAt || 0,
        nextAttemptAt: Math.max(failure.nextAttemptAt, err.retryAt || 0),
      });
    }
  }

  async function isEnabled(url) {
    return (await getFeeds()).some((feed) => feed.url === url);
  }

  async function run(manual, attempted) {
    const at = now();
    const attemptedBefore = attempted.size;
    const due = [...new Map((await getFeeds()).map((feed) => [feed.url, feed])).values()].filter(({ url }) => {
      if (attempted.has(url)) return false;
      const status = store.getFeedStatus(url);
      if (!status) return true;
      if (at < Math.max(status.cacheUntil ?? 0, status.retryUntil ?? 0)) return false;
      if (!manual) return at >= (status.nextAttemptAt ?? 0);
      return at - (status.lastAttemptAt ?? -Infinity) >= MIN_MANUAL_INTERVAL_MS;
    });
    const byHost = new Map();
    for (const feed of due) {
      const host = new URL(feed.url).hostname.replace(/\.$/, '');
      if (!byHost.has(host)) byHost.set(host, []);
      byHost.get(host).push(feed);
    }
    for (const [host, started] of lastRequestByHost) {
      if (performance.now() - started >= HOST_GAP_MS) lastRequestByHost.delete(host);
    }
    const groups = byHost.entries();
    let errors = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, byHost.size) }, async () => {
      for (const [host, feeds] of groups) {
        for (const feed of feeds) {
          try {
            const hostWait = (lastRequestByHost.get(host) ?? -Infinity) + HOST_GAP_MS - performance.now();
            if (hostWait > 0) await delay(Math.ceil(hostWait), undefined, { signal: abort.signal });
            // Space out overdue work even when every feed is on a different host.
            const time = performance.now();
            const slot = Math.max(nextRequestAt, time);
            nextRequestAt = slot + REQUEST_GAP_MS;
            if (slot > time) await delay(Math.ceil(slot - time), undefined, { signal: abort.signal });
            if (abort.signal.aborted) return;
            if (!(await isEnabled(feed.url)) || abort.signal.aborted) continue;
            attempted.add(feed.url);
            lastRequestByHost.set(host, performance.now());
            await refreshFeed(feed);
          } catch (err) {
            if (abort.signal.aborted) return;
            errors += 1;
            onError(err);
          }
        }
      }
    }));
    return { checked: attempted.size - attemptedBefore, errors };
  }

  /** Overlapping calls share one run. */
  function refresh({ manual = false } = {}) {
    if (abort.signal.aborted) return Promise.resolve({ checked: 0 });
    if (running) {
      rerunManual ||= manual && !isManual;
      return running;
    }
    isManual = manual;
    running = (async () => {
      const attempted = new Set();
      const result = await run(manual, attempted);
      if (rerunManual) {
        isManual = true;
        const next = await run(true, attempted);
        result.checked += next.checked;
        result.errors += next.errors;
      }
      if (!isManual && await isIdle() && !abort.signal.aborted) {
        await store.backfillFeed((await getFeeds()).map(({ url }) => url));
      }
      return result;
    })().finally(() => {
      running = null;
      rerunManual = false;
    });
    return running;
  }

  return {
    refresh,
    isRefreshing: () => running !== null,
    start() {
      if (timer || abort.signal.aborted) return;
      const tick = () => refresh().catch(onError);
      void tick();
      timer = setInterval(tick, tickMs);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      abort.abort();
      await running?.catch(() => {});
    },
  };
}

function headerValue(value) {
  return typeof value === 'string' && value.length <= 500 ? value : '';
}

// A median gap between recent entries ignores a single burst in an otherwise quiet feed.
function publicationActivity(entries) {
  const dates = [...new Set(entries.map(({ publishedAt }) => publishedAt).filter(Number.isFinite))]
    .sort((a, b) => b - a).slice(0, 7);
  if (dates.length < 3) return null;
  const gaps = dates.slice(1).map((date, index) => dates[index] - date).sort((a, b) => a - b);
  return { newestAt: dates[0], gapMs: gaps[Math.floor(gaps.length / 2)] };
}

function pollInterval(activity, at, intervalMs) {
  if (!activity) return intervalMs;
  return Math.min(intervalMs, Math.max(MIN_ADAPTIVE_INTERVAL_MS, activity.gapMs / 2, (at - activity.newestAt) / 2));
}

function cacheTiming(headers, at, previousLifetimeMs = 0) {
  const control = headers['cache-control'];
  const date = Date.parse(headers.date);
  const expires = Date.parse(headers.expires);
  const maxAge = typeof control === 'string' && /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?\s*(?:,|$)/i.exec(control);
  let cacheLifetimeMs = previousLifetimeMs;
  if (typeof control === 'string' && /(?:^|,)\s*no-cache(?:\s*[,=]|\s*$)/i.test(control)) cacheLifetimeMs = 0;
  else if (maxAge) cacheLifetimeMs = secondsToMs(maxAge[1]);
  else if (Number.isFinite(expires)) cacheLifetimeMs = Math.max(0, expires - (Number.isFinite(date) ? date : at));
  else if (headers.expires !== undefined) cacheLifetimeMs = 0;
  const age = Math.max(0, secondsToMs(headers.age), Number.isFinite(date) ? at - date : 0);
  return { cacheLifetimeMs, cacheUntil: at + Math.max(0, cacheLifetimeMs - age) };
}

function secondsToMs(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return 0;
  const ms = Number(value) * 1000;
  return Number.isSafeInteger(ms) ? ms : 0;
}

function retryAfter(value, at) {
  if (typeof value !== 'string') return 0;
  const deadline = /^\d+$/.test(value.trim()) ? at + secondsToMs(value) : Date.parse(value);
  return Number.isFinite(deadline) && deadline > at ? deadline : 0;
}
