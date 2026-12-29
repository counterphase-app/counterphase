/** Learning sync is atomic: one bad report consumes nothing, retries record both, and bad scores/ids never slip in. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { JsonFile } from '../server/storage.mjs';
import { allow, startFeature } from './server-door-helpers.mjs';

const HOUR = 3_600_000;
const T0 = new Date(2026, 11, 13, 12).getTime();
const FEED = { url: 'https://alpha.example/feed', title: 'Alpha', topic: 'Design' };
const words = (count) => 'word '.repeat(count).trim();
const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };

const entry = (feed, n, extra = {}) => ({
  guid: `g${n}`,
  url: `${new URL(feed.url).origin}/${n}`,
  title: `Alpha ${n}`,
  author: '',
  excerpt: '',
  body: words(460),
  publishedAt: T0 - n * HOUR,
  ...extra,
});
const entries = (feed, count) => Array.from({ length: count }, (_, n) => entry(feed, n));

const VISIT = { opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true };
const report = (reportId, id, extra = {}) => ({ reportId, at: T0 - 60_000, id, client: 'web', ...VISIT, ...extra });

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-sync-atomic-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

async function setUp(t) {
  const dataDir = await tempDir(t);
  const feeds = [FEED];
  const clock = { at: T0 };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  await store.recordFetch(FEED.url, entries(FEED, 6), ok);
  await store.upsertItems('mail:home', [
    { externalId: 'mail-1', kind: 'mail', sourceLabel: 'Home', title: 'Letter', author: '', sender: 'friend@example.com', body: 'Hello', publishedAt: T0 - HOUR },
    { externalId: 'event-1', kind: 'event', sourceLabel: 'Home', title: 'Dentist', body: 'Appointment', publishedAt: T0 - HOUR },
  ]);
  await allow(store, 'mail:home');
  const config = { format: CONFIG_FORMAT, ai: { type: 'none' }, interests: null, accounts: null, feeds };
  const open = [];
  t.after(async () => {
    for (const running of open) await running.stop();
    await store.close();
  });
  const start = async () => {
    const running = await startFeature(createAiModule({ tickMs: 5, settleMs: 0 }), {
      dataDir,
      store,
      readConfig: async () => structuredClone(config),
      getFeeds: async () => [...feeds],
      now,
      settings: new JsonFile(path.join(dataDir, 'ai.json')),
      onWarning: assert.fail,
    });
    open.push(running);
    const call = (route, body, by = 'person') => {
      const found = running.routes.find((one) => `${one.method} ${one.path}` === route);
      assert.ok(found, `missing route ${route}`);
      return found.handle({ body, by }).then((result) => result.body);
    };
    return { ...running, call };
  };
  const items = () => store.listItems(feeds);
  const readingIds = () => items().filter(({ sourceLabel, kind }) => sourceLabel === FEED.title && (!kind || kind === 'reading')).map(({ id }) => id);
  return { dataDir, store, feeds, clock, start, items, readingIds };
}

test('a bad second report rejects the whole batch, consuming neither event; a corrected retry records both and replay sees both', async (t) => {
  const { store, start, readingIds } = await setUp(t);
  const [first, second] = readingIds();
  assert.ok(first && second, 'two reading items are seeded');

  const firstId = 'sync-batch-0001';
  const secondId = 'sync-batch-0002';
  let running = await start();
  const badBatch = {
    reports: [
      report(firstId, first),
      report(secondId, second, { seconds: 42 }),
    ],
  };
  await assert.rejects(running.call('POST /api/ai/learning/sync', badBatch), { code: 'invalid_request' });
  await running.stop();

  const afterBad = store.readRecords('ai_state');
  assert.deepEqual(store.readRecords('ai_signals'), {}, 'the rejected batch recorded no signal');
  const seenAfterBad = afterBad.progress?.syncSeen;
  for (const id of [firstId, secondId]) assert.ok(!seenAfterBad || !Object.hasOwn(seenAfterBad, id), `the rejected batch consumed ${id}`);

  running = await start();
  const corrected = { reports: [report(firstId, first), report(secondId, second)] };
  assert.deepEqual(await running.call('POST /api/ai/learning/sync', corrected), { ok: true, recorded: 2, seen: 0, skipped: 0 });
  assert.deepEqual(await running.call('POST /api/ai/learning/sync', corrected), { ok: true, recorded: 0, seen: 2, skipped: 0 });
  await running.stop();

  const signals = store.readRecords('ai_signals');
  for (const id of [first, second]) {
    assert.equal(signals[id]?.did, 'finished');
    assert.equal(signals[id]?.visit?.readRatio, 0.9);
  }
  const seenAfterRetry = store.readRecords('ai_state').progress?.syncSeen;
  if (seenAfterRetry) for (const id of [firstId, secondId]) assert.equal(seenAfterRetry[id], T0 - 60_000);
});

test('a report with score or did is rejected even when the item is skipped or the report id is already seen', async (t) => {
  const { store, start, items, readingIds } = await setUp(t);
  const [item] = readingIds();
  const mail = items().find(({ kind }) => kind === 'mail');
  assert.ok(item && mail, 'a reading item and a mail item are seeded');

  const running = await start();
  const skippedId = 'sync-skip-0001';
  for (const extra of [{ score: 100 }, { did: 'finished' }, { value: 99 }]) {
    await assert.rejects(
      running.call('POST /api/ai/learning/sync', { reports: [{ ...report(skippedId, mail.id), ...extra }] }),
      { code: 'invalid_request' },
      `skipped report with ${JSON.stringify(extra)}`,
    );
  }
  assert.deepEqual(await running.call('POST /api/ai/learning/sync', { reports: [report(skippedId, mail.id)] }), { ok: true, recorded: 0, seen: 0, skipped: 1 });

  const seenId = 'sync-seen-0001';
  assert.deepEqual(await running.call('POST /api/ai/learning/sync', { reports: [report(seenId, item)] }), { ok: true, recorded: 1, seen: 0, skipped: 0 });
  for (const extra of [{ score: 100 }, { did: 'finished' }, { value: 99 }]) {
    await assert.rejects(
      running.call('POST /api/ai/learning/sync', { reports: [{ ...report(seenId, item), ...extra }] }),
      { code: 'invalid_request' },
      `seen report with ${JSON.stringify(extra)}`,
    );
  }
  assert.deepEqual(await running.call('POST /api/ai/learning/sync', { reports: [report(seenId, item)] }), { ok: true, recorded: 0, seen: 1, skipped: 0 });
  await running.stop();

  const signals = store.readRecords('ai_signals');
  assert.equal(signals[item]?.did, 'finished');
  assert.equal(signals[mail.id], undefined, 'a mail item is never recorded');
});

test('non-string ids and reportIds and Object.prototype report ids are rejected as invalid_request', async (t) => {
  const { store, start, readingIds } = await setUp(t);
  const [item] = readingIds();
  assert.ok(item);

  const running = await start();
  const bad = [
    report(12345678, item),
    report(null, item),
    report({ id: 'x' }, item),
    report(['sync-array-0001'], item),
    report(true, item),
    report('short', item),
    report('__proto__', item),
    report('constructor', item),
    report('toString', item),
    report('hasOwnProperty', item),
    report('isPrototypeOf', item),
    report('sync-good-0001', 5),
    report('sync-good-0002', null),
    report('sync-good-0003', { id: item }),
    report('sync-good-0004', [item]),
    report('sync-good-0005', true),
  ];
  for (const one of bad) {
    await assert.rejects(
      running.call('POST /api/ai/learning/sync', { reports: [one] }),
      { code: 'invalid_request' },
      `reportId=${String(one.reportId)} id=${String(one.id)}`,
    );
  }
  await running.stop();

  assert.deepEqual(store.readRecords('ai_signals'), {}, 'no rejected report recorded a signal');
  const seen = store.readRecords('ai_state').progress?.syncSeen;
  assert.ok(!seen || Object.keys(seen).length === 0, 'no rejected report consumed a report id');
});
