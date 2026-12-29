/**
 * Learning sync across web, Mac and iPhone: idempotent client reports, server-only weights, and refusal of
 * private / No AI items. Uses synthetic fixtures only; no network, no git, no real data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { allow, startFeature } from './server-door-helpers.mjs';
import { EVENTS } from '../server/contract.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { pickChecks } from '../server/modules/ai/daily-check.mjs';
import ai, { createAiModule } from '../server/modules/ai/index.mjs';
import { MAX_REPORTS, SYNC_AT_SKEW_MS, SYNC_MAX_AGE_MS } from '../server/modules/ai/learning-sync.mjs';
import { readRunningServer } from '../server/commands/running-server.mjs';
import { AGENT_HEADER } from '../server/live-server.mjs';
import { approveAgent, registerKeeper } from './approved-agent.mjs';
import { startServer } from '../server/run-server.mjs';
import { JsonFile } from '../server/storage.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = new Date(2026, 11, 13, 12).getTime();
const ALPHA = { url: 'https://a.example/feed', title: 'Alpha', topic: 'Design' };
const words = (count) => 'word '.repeat(count).trim();
const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };
const NAMES = ['amber', 'birch', 'cedar', 'dune', 'ember', 'fjord', 'grove', 'heron', 'inlet', 'jetty', 'knoll', 'lagoon'];
const entry = (feed, n, extra = {}) => ({
  guid: `g${n}`, url: `${new URL(feed.url).origin}/${n}`, title: `${NAMES[n % 12]} ${feed.title}${n}`, author: '', excerpt: '', body: words(460), publishedAt: T0 - n * HOUR, ...extra,
});
const entries = (feed, count, extra) => Array.from({ length: count }, (_, n) => entry(feed, n, extra));

/** One finished report, non-teaser and in Focus, for a public reading item. */
const finish = (id, at, reportId) => ({ reportId, at, id, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
/** One partial read that must never add up to finished. */
const read = (id, at, reportId) => ({ reportId, at, id, focus: true, fullText: true, readRatio: 0.35, seenRatio: 1, endReached: false });

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-sync-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

async function setUp(t, { feeds = [ALPHA], clock = { at: T0 } } = {}) {
  const dataDir = await tempDir(t);
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const config = { format: CONFIG_FORMAT, ai: { type: 'none' }, interests: null, accounts: null, feeds };
  const open = [];
  t.after(async () => {
    for (const running of open) await running.stop();
    await store.close();
  });
  const start = async () => {
    const running = await startFeature(createAiModule({ tickMs: 5, settleMs: 0 }), {
      dataDir, store, readConfig: async () => config, getFeeds: async () => [...feeds], now, settings: new JsonFile(path.join(dataDir, 'ai.json')), onWarning: assert.fail,
    });
    open.push(running);
    const call = (route, body, by = 'person') => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by }).then((result) => result.body);
    const sync = (reports, by = 'person') => call('POST /api/ai/learning/sync', { reports }, by);
    const syncBody = (body, by = 'person') => call('POST /api/ai/learning/sync', body, by);
    return {
      ...running, call, sync, syncBody,
      items: () => running.decorate(store.listItems(feeds)),
      learnt: async () => Object.fromEntries((await call('GET /api/ai/status')).learnt.map(({ name, text }) => [name, text.split('. ')[0]])),
    };
  };
  const ids = (feed) => store.listItems(feeds).filter(({ sourceLabel }) => sourceLabel === feed.title).map(({ id }) => id);
  const signals = async (running) => {
    await running.stop();
    return store.readRecords('ai_signals');
  };
  return { dataDir, store, start, feeds, clock, ids, signals };
}

// ---- Run 1: endpoint, validation and refusal ------------------------------------------------

test('one finished report is recorded with the event time', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 5), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  const at = T0 + 1000;
  const res = await running.sync([finish(a, at, 'rpt-0001')]);
  assert.deepEqual(res, { ok: true, recorded: 1, seen: 0, skipped: 0 });
  const saved = await signals(running);
  assert.equal(saved[a].did, 'finished');
  assert.equal(saved[a].at, at, 'the signal keeps the event time, not the sync time');
});

test('malformed batches are refused whole, before any state changes', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 4), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  const at = T0 + 1000;
  const mk = (over = {}) => ({ ...finish(a, at, 'rpt-0001'), ...over });

  const badBodies = [null, 'x', [], 42, {}, { reports: 'x' }, { reports: null }, { reports: {} }, { reports: Array(MAX_REPORTS + 1).fill(mk()) }];
  for (const [i, bad] of badBodies.entries()) {
    await assert.rejects(running.syncBody(bad), { code: 'invalid_request' }, `bad body #${i}`);
  }
  for (const reports of [[1], [null], ['x'], [42]]) {
    await assert.rejects(running.sync(reports), { code: 'invalid_request' }, JSON.stringify(reports));
  }

  const invalidFields = [
    { reportId: 7 }, { reportId: 'x' }, { reportId: 'rpt' }, { reportId: '__proto__' }, { reportId: 'constructor' }, { reportId: 'x'.repeat(129) },
    { at: 1.5 }, { at: 0 }, { at: -10 }, { at: at + SYNC_AT_SKEW_MS + 1 }, { at: at - SYNC_MAX_AGE_MS - 2000 },
    { client: 'x'.repeat(17) }, { passed: 1 },
    { seconds: 10 }, { minutes: 5 }, { played: 10 }, { position: 10 }, { depth: 0.5 }, { score: 100 }, { value: 99 }, { did: 'finished' },
    { readRatio: 1.5 }, { readRatio: -0.1 }, { seenRatio: 2 }, { opened: 1 }, { idle: -1 },
  ];
  for (const one of invalidFields) {
    await assert.rejects(running.sync([mk(one)]), { code: 'invalid_request' }, JSON.stringify(one));
  }

  // A valid report followed by an invalid one records nothing at all: the receipt is not stored either.
  await assert.rejects(running.sync([mk({ reportId: 'rpt-0002' }), mk({ readRatio: 2 })]), { code: 'invalid_request' });
  assert.deepEqual(await running.sync([mk({ reportId: 'rpt-0002' })]), { ok: true, recorded: 1, seen: 0, skipped: 0 });
  const saved = await signals(running);
  assert.deepEqual(Object.keys(saved), [a], 'the invalid batch recorded nothing');
});

test('only the person can report; agents and Ask are refused without a hint', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  for (const by of ['agent', 'ask']) {
    await assert.rejects(running.sync([finish(a, T0 + 1, 'rpt-0001')], by), { code: 'not_allowed' }, by);
  }
});

test('mail, event, private and No AI items are skipped, never recorded', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 6), ok);
  await store.upsertItems('mail:home', [1, 2].map((n) => ({ externalId: `m${n}`, kind: 'mail', sourceLabel: 'Home', title: `Letter ${NAMES[n]}`, publishedAt: T0 - n })));
  await store.upsertItems('mail:home', [{ externalId: 'e1', kind: 'event', sourceLabel: 'Home', title: 'Dentist', publishedAt: T0 }]);
  await allow(store, 'mail:home');
  const reading = ids(ALPHA);
  const privateId = reading[0];
  const noAiId = reading[1];
  await store.choose([['mark', privateId, { at: T0, by: 'person' }]], { by: 'person' });
  await store.saveRecords({ local_labels: { [noAiId]: { label: 'health', confidence: 1, action: 'person-rule', at: T0 } } });

  const running = await start();
  const all = store.listItems([ALPHA]);
  const mailId = all.find(({ kind }) => kind === 'mail').id;
  const eventId = all.find(({ kind }) => kind === 'event').id;
  const at = T0 + 1;
  const res = await running.sync([
    finish(mailId, at, 'rpt-mail-1'),
    finish(eventId, at, 'rpt-evt-1'),
    finish(privateId, at, 'rpt-priv-1'),
    finish(noAiId, at, 'rpt-noai-1'),
  ]);
  assert.deepEqual(res, { ok: true, recorded: 0, seen: 0, skipped: 4 });
  assert.deepEqual(await signals(running), {}, 'nothing was recorded for refused items');
});

// ---- Run 2: idempotency, restart safety and strongest evidence --------------------------------

test('a report id teaches once; retries are seen and never move the signal', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 4), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  const rep = finish(a, T0 + 1000, 'rpt-0001');
  assert.deepEqual(await running.sync([rep]), { ok: true, recorded: 1, seen: 0, skipped: 0 });
  assert.deepEqual(await running.sync([rep]), { ok: true, recorded: 0, seen: 1, skipped: 0 });
  const saved = await signals(running);
  assert.equal(saved[a].did, 'finished');
  assert.equal(saved[a].at, T0 + 1000, 'the timestamp does not move on a retry');
});

test('one item is one signal: the strongest evidence wins in either order', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 5), ok);

  // Weaker then stronger -> finished, at the stronger event time.
  let running = await start();
  const [a] = ids(ALPHA);
  await running.sync([read(a, T0 + 1000, 'rpt-read-1')]);
  await running.sync([finish(a, T0 + 2000, 'rpt-fin-1')]);
  let saved = await signals(running);
  assert.equal(saved[a].did, 'finished');
  assert.equal(saved[a].at, T0 + 2000);

  // Stronger then weaker stays finished, and its earlier time is not regressed.
  running = await start();
  const b = ids(ALPHA)[1];
  await running.sync([finish(b, T0 + 2000, 'rpt-fin-2')]);
  await running.sync([read(b, T0 + 3000, 'rpt-read-2')]);
  saved = await signals(running);
  assert.equal(saved[b].did, 'finished');
  assert.equal(saved[b].at, T0 + 2000, 'a weaker, later report does not regress the stronger observation');
});

test('three partial reads never add up to finished', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  for (const n of [1, 2, 3]) await running.sync([read(a, T0 + n * 1000, `rpt-read-${n}`)]);
  const saved = await signals(running);
  assert.equal(saved[a].did, 'read');
  assert.equal(saved[a].visit.readRatio, 0.35, 'ratios merge by maximum, never by summing');
});

test('deduplication survives a restart', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  let running = await start();
  const [a] = ids(ALPHA);
  const rep = finish(a, T0 + 1000, 'rpt-0001');
  await running.sync([rep]);
  await running.stop();
  running = await start();
  assert.deepEqual(await running.sync([rep]), { ok: true, recorded: 0, seen: 1, skipped: 0 });
  const saved = await signals(running);
  assert.equal(saved[a].did, 'finished');
  assert.equal(saved[a].at, T0 + 1000);
});

test('receipts are persisted in ai_state progress', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  await running.sync([finish(a, T0 + 1000, 'rpt-0001')]);
  await running.stop();
  const progress = store.readRecords('ai_state').progress;
  assert.equal(progress.syncSeen['rpt-0001'], T0 + 1000);
});

test('a malformed second report is rejected whole, then the corrected batch records', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  const good1 = read(a, T0 + 1000, 'rpt-0001');
  const good2 = finish(a, T0 + 2000, 'rpt-0002');
  await assert.rejects(running.sync([good1, { ...good2, score: 1 }]), { code: 'invalid_request' });
  assert.deepEqual(await running.sync([good1, good2]), { ok: true, recorded: 2, seen: 0, skipped: 0 });
});

test('hostile fields are refused even on reports that would be seen or skipped', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  const rep = finish(a, T0 + 1000, 'rpt-0001');
  await running.sync([rep]);
  // A duplicate with a hostile field is still refused, not silently 'seen'.
  await assert.rejects(running.sync([{ ...rep, score: 1 }]), { code: 'invalid_request' });
  // A missing item (would be skipped) with a hostile field is still refused.
  await assert.rejects(running.sync([{ reportId: 'rpt-0002', at: T0 + 1000, id: `feed-${'0'.repeat(24)}`, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true, did: 'finished' }]), { code: 'invalid_request' });
});

test('strict safe report ids refuse numeric and prototype names', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const [a] = ids(ALPHA);
  for (const reportId of [123, '__proto__', 'constructor', 'hasOwnProperty', 'toString', 'valueOf']) {
    await assert.rejects(running.sync([{ reportId, at: T0 + 1000, id: a, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true }]), { code: 'invalid_request' }, String(reportId));
  }
});

test('corrupted saved receipts are dropped on restore', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const [a] = ids(ALPHA);
  const receipts = {
    'good-id-1': T0 + 1000,
    'bad!id': T0 + 1000,
    'not-a-time': 'nope',
    fractional: 1.5,
    'too-old': T0 - SYNC_MAX_AGE_MS - 1,
  };
  Object.defineProperty(receipts, '__proto__', { value: T0 + 1000, enumerable: true, writable: true, configurable: true });
  await store.saveRecords({ ai_state: { settings: { mode: 'background' }, progress: { syncSeen: receipts } } });

  const running = await start();
  const rep = finish(a, T0 + 1000, 'good-id-1');
  assert.deepEqual(await running.sync([rep]), { ok: true, recorded: 0, seen: 1, skipped: 0 }, 'the good receipt survived');
  await running.stop();
  assert.deepEqual(store.readRecords('ai_state').progress.syncSeen, { 'good-id-1': T0 + 1000 });
});

test('the client label never affects weighting', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const [a, b] = ids(ALPHA);
  await running.sync([{ ...finish(a, T0 + 1000, 'rpt-web-1'), client: 'web' }]);
  await running.sync([{ ...finish(b, T0 + 1000, 'rpt-phone-1'), client: 'iphone' }]);
  const saved = await signals(running);
  assert.equal(saved[a].did, 'finished');
  assert.equal(saved[b].did, 'finished');
  assert.equal(saved[a].value, saved[b].value, 'web and phone weigh the same');
  assert.ok(!('client' in saved[a]) && !('client' in saved[b]), 'the client label never leaks into the signal');
});

test('a late report is attributed to the day it happened, not the sync day', async (t) => {
  const { store, start, ids, clock } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 5), ok);
  const running = await start();
  running.items();
  running.items(); // build the page and the day-0 check
  const [a] = ids(ALPHA);
  const eventAt = T0 + HOUR;
  clock.at = T0 + 3 * DAY; // reported three days later
  await running.sync([finish(a, eventAt, 'rpt-0001')]);
  await running.stop();
  const checks = Object.values(pickChecks(store.readRecords('ai_state')));
  assert.equal(checks.length, 1, 'one check for the day the page was built');
  assert.equal(checks[0].places[a][2], 2, 'finished on the day it happened');
  assert.equal(store.readRecords('ai_signals')[a].at, eventAt);
});

test('sync emits no visit or people signals', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 3), ok);
  const running = await start();
  const heard = [];
  for (const type of Object.values(EVENTS)) store.events.on(type, (payload) => heard.push([type, payload]));
  const [a] = ids(ALPHA);
  await running.sync([finish(a, T0 + 1000, 'rpt-0001')]);
  assert.deepEqual(heard, [], 'the sync path writes learning signals only, no people or visit events');
});

// ---- Real route integration ------------------------------------------------------------------

test('the real server refuses agents and programs on the sync route', async (t) => {
  const dataDir = await tempDir(t);
  const config = createConfigFile(dataDir);
  await config.write({ ...(await config.read()), ai: { type: 'none' }, feeds: [ALPHA] });
  let store;
  let items;
  const seed = {
    id: 'sources',
    start: async (ctx) => {
      ({ store } = ctx);
      items = () => ctx.doors.person.listItems([ALPHA]);
      await store.recordFetch(ALPHA.url, entries(ALPHA, 4).map((one) => ({ ...one, publishedAt: Date.now() })), ok);
      return {};
    },
  };
  const server = await startServer({ dataDir, port: 0, modules: [registerKeeper, seed, ai], refreshInBackground: false, fetchFn: async () => assert.fail('no network') });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const post = async (route, payload, headers) => {
    const response = await fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: typeof payload === 'string' ? payload : JSON.stringify(payload) });
    return { status: response.status, ...(await response.json()) };
  };
  const { token } = await post('/api/session', {}, { [SERVER_API.launchHeader]: hash.slice('#cap='.length) });
  const person = { [SERVER_API.tokenHeader]: token };
  const program = { [SERVER_API.tokenHeader]: (await readRunningServer(dataDir)).token, [AGENT_HEADER]: await approveAgent(dataDir) };
  const [item] = items().filter(({ kind }) => kind === 'reading');
  const body = { reports: [finish(item.id, Date.now(), 'rpt-0001')] };

  const asPerson = await post('/api/ai/learning/sync', body, person);
  assert.equal(asPerson.status, 200);
  assert.equal(asPerson.recorded, 1);
  assert.deepEqual((({ status, code }) => ({ status, code }))(await post('/api/ai/learning/sync', body, program)), { status: 403, code: 'not_allowed' });
  assert.equal((await post('/api/ai/learning/sync', body, {})).status, 403, 'without access');
});

test('reports skipped during Pause or Off stay skipped after resume and restart', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 4), ok);
  const [a, b, c] = ids(ALPHA);
  const paused = finish(a, T0, 'pause-0001');
  const off = finish(b, T0, 'disabled-0001');
  const running = await start();
  await running.call('POST /api/ai/learning/pause', { until: null });
  assert.equal((await running.sync([paused])).skipped, 1);
  await running.call('POST /api/ai/learning/off', { off: true });
  assert.equal((await running.sync([off])).skipped, 1);
  await running.call('POST /api/ai/learning/resume', {});
  assert.deepEqual(await signals(running), {});
  const restarted = await start();
  assert.deepEqual(await restarted.sync([paused, off, finish(c, T0, 'resumed-0001')]),
    { ok: true, recorded: 1, seen: 2, skipped: 0 });
  assert.deepEqual(Object.keys(await signals(restarted)), [c]);
});
