import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openFeedStore } from '../server/feed-store.mjs';
import { createRefresher } from '../server/refresher.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const T0 = Date.UTC(2026, 11, 18, 12);
const ACTIVE = { url: 'https://active.example/feed', title: 'Active' };
const QUIET = { url: 'https://quiet.example/feed', title: 'Quiet' };
const rss = (dates = []) => Buffer.from(`<rss><channel><title>Example</title>${dates.map((date, i) =>
  `<item><title>Item ${i}</title><guid>item-${i}</guid><pubDate>${new Date(date).toUTCString()}</pubDate></item>`
).join('')}</channel></rss>`);
const reply = (url, status, headers = {}, body = rss()) => ({ url, status, headers, body });

async function setup(t, fetchFn) {
  const dataDir = await mkdtemp(join(tmpdir(), 'counterphase-refresh-'));
  let at = T0;
  const now = () => at;
  let store = await openFeedStore({ dataDir, now });
  const refreshers = [];
  t.after(async () => {
    for (const refresher of refreshers) await refresher.stop();
    await store.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return {
    setTime(time) { at = time; },
    status: (feed) => store.getFeedStatus(feed.url),
    async reopen() {
      await store.close();
      store = await openFeedStore({ dataDir, now });
    },
    create(getFeeds, options = {}) {
      const refresher = createRefresher({ store, getFeeds, fetchFn, now, ...options });
      refreshers.push(refresher);
      return refresher;
    },
  };
}

test('publication gaps speed up active feeds and 304s let quieting feeds slow down', async (t) => {
  const requests = [];
  const scenario = await setup(t, async (url, { headers }) => {
    requests.push([url, headers]);
    if (headers['If-None-Match']) return reply(url, 304);
    const dates = url === ACTIVE.url ? [1, 5, 9, 13].map((age) => T0 - age * MINUTE) : [];
    return reply(url, 200, { etag: '"v1"' }, rss(dates));
  });
  const refresher = scenario.create(async () => [ACTIVE, QUIET, ACTIVE]);
  assert.equal((await refresher.refresh()).checked, 2);
  assert.equal(scenario.status(ACTIVE).nextAttemptAt, T0 + 5 * MINUTE);
  assert.equal(scenario.status(QUIET).nextAttemptAt, T0 + 30 * MINUTE);
  scenario.setTime(T0 + 5 * MINUTE);
  assert.equal((await refresher.refresh()).checked, 1);
  assert.equal(requests[2][1]['If-None-Match'], '"v1"');
  scenario.setTime(T0 + 20 * MINUTE);
  await refresher.refresh();
  assert.equal(scenario.status(ACTIVE).nextAttemptAt, T0 + 30.5 * MINUTE);
  assert.equal(requests.filter(([url]) => url === QUIET.url).length, 1);
});

test('startup and a late background tick check only due data across restarts and wake', async (t) => {
  let announce;
  const requests = [];
  const scenario = await setup(t, async (url) => {
    requests.push(url);
    announce?.();
    return url === QUIET.url ? reply(url, 200, {
      date: new Date(T0 - MINUTE).toUTCString(), 'cache-control': 'public, max-age=7200', age: '120',
    }) : reply(url, 200);
  });
  const feeds = async () => [ACTIVE, QUIET];
  const original = scenario.create(feeds);
  await original.refresh();
  await original.stop();
  assert.equal(scenario.status(QUIET).cacheUntil, T0 + 118 * MINUTE);
  await scenario.reopen();
  scenario.setTime(T0 + 31 * MINUTE);
  // A short real timer with a controlled wall clock simulates the first tick after sleep.
  const restarted = scenario.create(feeds, { tickMs: 20 });
  restarted.start();
  restarted.start();
  await restarted.refresh();
  assert.deepEqual(requests, [ACTIVE.url, QUIET.url, ACTIVE.url]);

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('No background tick after wake')), 2000);
    announce = () => {
      clearTimeout(timeout);
      resolve();
    };
    scenario.setTime(T0 + 70 * MINUTE);
  });
  await restarted.refresh();
  assert.deepEqual(requests, [ACTIVE.url, QUIET.url, ACTIVE.url, ACTIVE.url]);
  assert.equal((await restarted.refresh({ manual: true })).checked, 0);
});

test('cache headers from a 304 and Retry-After survive a restart and block manual requests', async (t) => {
  const scenario = await setup(t, async (url, { headers }) => {
    if (url === ACTIVE.url) {
      if (headers['If-None-Match']) return reply(url, 304, { 'cache-control': 'max-age=7200', etag: '"v2"' });
      return reply(url, 200, { etag: '"v1"', date: new Date(T0).toUTCString(), expires: new Date(T0 + 45 * MINUTE).toUTCString() });
    }
    return reply(url, 429, { 'retry-after': new Date(T0 + 2 * DAY).toUTCString() });
  });
  const feeds = async () => [ACTIVE, QUIET];
  const original = scenario.create(feeds);
  await original.refresh();
  assert.equal(scenario.status(QUIET).nextAttemptAt, T0 + 2 * DAY);
  scenario.setTime(T0 + 30 * MINUTE);
  assert.equal((await original.refresh({ manual: true })).checked, 0);
  scenario.setTime(T0 + 45 * MINUTE);
  assert.equal((await original.refresh()).checked, 1);
  assert.equal(scenario.status(ACTIVE).etag, '"v2"');
  assert.equal(scenario.status(ACTIVE).nextAttemptAt, T0 + 165 * MINUTE);
  await original.stop();
  await scenario.reopen();
  scenario.setTime(T0 + 100 * MINUTE);
  const restarted = scenario.create(feeds);
  assert.equal((await restarted.refresh({ manual: true })).checked, 0);
});

test('overlapping manual refresh checks each URL at most once and respects removed feeds', async (t) => {
  const removed = { url: 'https://active.example/removed', title: 'Removed' };
  let feeds = [ACTIVE, removed, QUIET];
  let started;
  let release;
  const inFlight = new Promise((resolve) => { started = resolve; });
  const waiting = new Promise((resolve) => { release = resolve; });
  const requests = [];
  const scenario = await setup(t, async (url) => {
    requests.push(url);
    if (url === ACTIVE.url) {
      started();
      await waiting;
    }
    return reply(url, 200);
  });
  const refresher = scenario.create(async () => feeds);
  const automatic = refresher.refresh();
  await inFlight;
  feeds = [ACTIVE, QUIET];
  scenario.setTime(T0 + 2 * MINUTE);
  const manual = refresher.refresh({ manual: true });
  release();
  assert.equal(automatic, manual);
  assert.equal((await manual).checked, 2);
  assert.deepEqual(requests, [ACTIVE.url, QUIET.url]);
  assert.equal(scenario.status(removed), null);
});

test('same-host backlog is serial and a manual check can bypass the normal cadence', async (t) => {
  const second = { url: 'https://active.example/second', title: 'Second' };
  const checked = [];
  const scenario = await setup(t, async (url) => {
    checked.push({ url, at: performance.now() });
    return reply(url, 200);
  });
  const refresher = scenario.create(async () => [ACTIVE, second]);
  assert.equal((await refresher.refresh()).checked, 2);
  assert.deepEqual(checked.map(({ url }) => url), [ACTIVE.url, second.url]);
  assert.ok(checked[1].at - checked[0].at >= 990, 'starts on one host are roughly one second apart');
  scenario.setTime(T0 + MINUTE);
  assert.equal((await refresher.refresh()).checked, 0);
  assert.equal((await refresher.refresh({ manual: true })).checked, 2);
});

test('manual retries wait one minute and respect publisher deadlines after HTTP failures', async (t) => {
  const requests = [];
  const attempts = new Map();
  const scenario = await setup(t, async (url) => {
    requests.push(url);
    const attempted = attempts.get(url);
    attempts.set(url, true);
    if (attempted) return reply(url, 200);
    return reply(url, 503, url === QUIET.url ? { 'retry-after': '90' } : {});
  });
  const original = scenario.create(async () => [ACTIVE, QUIET]);
  assert.equal((await original.refresh()).checked, 2);
  assert.equal(scenario.status(ACTIVE).nextAttemptAt, T0 + 30 * MINUTE);
  assert.equal(scenario.status(QUIET).retryUntil, T0 + 90_000);
  await original.stop();
  await scenario.reopen();
  const restarted = scenario.create(async () => [ACTIVE, QUIET]);
  scenario.setTime(T0 + MINUTE - 1);
  assert.equal((await restarted.refresh({ manual: true })).checked, 0);
  scenario.setTime(T0 + MINUTE);
  assert.equal((await restarted.refresh()).checked, 0);
  assert.equal((await restarted.refresh({ manual: true })).checked, 1);
  assert.deepEqual(requests, [ACTIVE.url, QUIET.url, ACTIVE.url]);
  assert.equal(scenario.status(ACTIVE).error, null);
  assert.match(scenario.status(QUIET).error, /HTTP 503/);
  scenario.setTime(T0 + 90_000);
  assert.equal((await restarted.refresh()).checked, 0);
  assert.equal((await restarted.refresh({ manual: true })).checked, 1);
  assert.deepEqual(requests, [ACTIVE.url, QUIET.url, ACTIVE.url, QUIET.url]);
  assert.equal(scenario.status(QUIET).error, null);
});

test('a check that brings nothing new leaves the list of the page as it was', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'counterphase-refresh-'));
  const store = await openFeedStore({ dataDir, now: () => T0 });
  t.after(async () => {
    await store.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const entry = (n, title = `Item ${n}`) => ({ guid: `item-${n}`, url: `https://active.example/${n}`, title, author: '', excerpt: '', body: '', publishedAt: T0 - n * MINUTE });
  const check = async (entries, error = null) => {
    const before = store.getRevision();
    await store.recordFetch(ACTIVE.url, entries, { lastSuccessAt: T0, error });
    return before !== store.getRevision();
  };
  assert.equal(await check([entry(1), entry(2)]), true, 'the first check');
  assert.equal(await check([entry(1), entry(2)]), false, 'the same entries again');
  assert.equal(await check(null), false, 'not modified');
  assert.equal(await check([entry(1), entry(2, 'A better title')]), true, 'a changed entry');
  assert.equal(await check([entry(1), entry(2, 'A better title'), entry(3)]), true, 'a new entry');
  assert.equal(await check(null, 'The site did not answer.'), true, 'a problem');
  assert.equal(await check(null), true, 'the problem is over');
});
