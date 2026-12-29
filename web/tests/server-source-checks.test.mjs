import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { createRefresher } from '../server/refresher.mjs';
import { CounterphaseError } from '../server/errors.mjs';
import { afterFailure, judgeSource, watchSleep } from '../server/source-checks.mjs';
import { describeChecks } from '../src/state/sourceChecks.js';
import { fakeCredentials, message, PASSWORD, startImap, startModule, USER } from './server-mail-helpers.mjs';
import { BETA, connect, HOSTILE, launch, PAGES } from './server-tell-agent-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T = new Date(2026, 11, 13, 8, 10).getTime();
const feed = { id: 'https://a.example/feed', title: 'Alpha', type: 'feed', everyMs: 30 * MINUTE };
const state = (status, { at = T, awakeSince = 0, ...source } = {}) => judgeSource({ ...feed, ...source }, status, { at, awakeSince }).state;

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-checks-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

test('a source is out of date after two hours, or after twice its interval when that is longer', () => {
  const checked = (ago) => ({ lastAttemptAt: T - ago, lastSuccessAt: T - ago, error: null });
  assert.equal(state(null), 'waiting');
  assert.equal(state(checked(2 * HOUR)), 'ok');
  assert.equal(state(checked(2 * HOUR + 1)), 'outdated');
  assert.equal(state(checked(5 * HOUR), { everyMs: 3 * HOUR }), 'ok');
  assert.equal(state({ ...checked(5 * MINUTE), error: 'No.', failures: 1 }), 'failed');
});

test('after a sleep a source is checked first and judged then', () => {
  const asleep = { lastAttemptAt: T - 9 * HOUR, lastSuccessAt: T - 9 * HOUR, error: null };
  assert.equal(state(asleep, { awakeSince: T - MINUTE }), 'checking');
  assert.equal(state(asleep, { awakeSince: T - 6 * MINUTE }), 'outdated');
  // The network was not back yet: tried again after a minute, and not called a failure.
  const failure = { at: T, awakeSince: T - MINUTE, isNetwork: true, error: 'Could not reach the site.', delayOf: () => 30 * MINUTE };
  const early = { ...asleep, ...afterFailure(asleep, failure) };
  assert.deepEqual([early.failures, early.nextAttemptAt, state(early, { awakeSince: T - MINUTE })], [1, T + MINUTE, 'checking']);
  assert.equal(state(early, { at: T + 5 * MINUTE, awakeSince: T - MINUTE }), 'failed');
  // A bad answer is a failure at once. A source that failed before the sleep is one until its next check is due.
  assert.equal(afterFailure(asleep, { ...failure, isNetwork: false }).nextAttemptAt, T + 30 * MINUTE);
  assert.equal(state({ ...asleep, ...afterFailure(asleep, { ...failure, isNetwork: false }) }, { awakeSince: T - MINUTE }), 'failed');
  assert.equal(state({ ...asleep, failures: 4, error: 'No.', nextAttemptAt: T + 12 * HOUR }, { awakeSince: T - MINUTE }), 'failed');
  assert.equal(state({ ...asleep, failures: 4, error: 'No.', nextAttemptAt: T - HOUR }, { awakeSince: T - MINUTE }), 'checking');

  let at = T;
  const sleep = watchSleep({ now: () => at });
  at += MINUTE;
  assert.equal(sleep.awakeSince(), T);
  at += 8 * HOUR;
  assert.equal(sleep.awakeSince(), at);
  sleep.stop();
});

test('one line says it for all sources', () => {
  const source = (title, kind = 'ok', succeededAt = T) => ({ title, state: kind, succeededAt });
  const say = (...sources) => describeChecks(sources, { now: T + HOUR });
  assert.equal(say(), '');
  assert.equal(say(source('A'), source('B', 'ok', T + MINUTE)), 'Checked 2 sources at 08:10.');
  assert.equal(say(source('A', 'failed'), source('B', 'outdated')), '2 sources could not be checked: A, B.');
  assert.equal(say(source('A', 'failed'), source('B'), source('C')), '1 source could not be checked: A. The other 2 were checked at 08:10.');
  assert.equal(say(...['A', 'B', 'C', 'D', 'E'].map((title) => source(title, 'failed'))), '5 sources could not be checked: A, B, C and 2 more.');
  assert.equal(say(source('A', 'waiting', null)), '1 source waits for its first check: A.');
  assert.equal(say(source('A', 'checking')), 'Checking 1 source now.');
  assert.match(describeChecks([source('A', 'ok', T - 24 * HOUR)], { now: T }), /^Checked 1 source at Sat,? 12 Dec,? (at )?08:10\.$/);
  assert.doesNotMatch(describeChecks([source(HOSTILE, 'failed')], { withNames: false }), /Ignore/);
});

test('the refresher keeps a feed that only lost its network for a moment out of the failures', async (t) => {
  const store = await openFeedStore({ dataDir: await tempDir(t), now: () => T });
  t.after(() => store.close());
  await store.recordFetch(feed.id, [], { lastAttemptAt: T - 9 * HOUR, lastSuccessAt: T - 9 * HOUR, nextAttemptAt: T - 8 * HOUR, failures: 0, error: null });
  const refresher = createRefresher({
    store, getFeeds: async () => [{ url: feed.id, title: 'Alpha' }], now: () => T, awakeSince: () => T - MINUTE,
    fetchFn: async () => { throw new CounterphaseError('Could not reach the site.', 'unreachable'); },
  });
  await refresher.refresh();
  assert.equal(store.getFeedStatus(feed.id).nextAttemptAt, T + MINUTE);
  await refresher.stop();
});

test('what is known about a mail account outlives a restart, and goes with the account', async (t) => {
  const imap = await startImap(t, { messages: [{ uid: 1, raw: message({ From: 'Bo <bo@example.org>', Subject: 'One' }) }] });
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const first = await startModule(t, { dataDir, credentials });
  const { accounts: [{ id }] } = await first.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  const source = `mail:${id}`;
  assert.deepEqual(first.sources().map(({ id: from, title, type }) => [from, title, type]), [[source, 'Home', 'mail']]);
  const succeededAt = first.store.getFeedStatus(source).lastSuccessAt;
  imap.password = 'changed';
  await first.call('check', { id });
  for (let i = 0; i < 400 && !first.store.getFeedStatus(source).error; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  await first.stop();
  await first.store.close();

  const store = await openFeedStore({ dataDir });
  assert.deepEqual([store.getFeedStatus(source).lastSuccessAt, store.getFeedStatus(source).needsAttention], [succeededAt, true]);
  await store.close();
  // Before it looked again, the account is as it was.
  const again = await startModule(t, { dataDir, credentials, tickMs: 60_000 });
  const { accounts: [known] } = await again.call('accounts');
  assert.deepEqual([known.state, known.checkedAt], ['attention', succeededAt]);
  await again.call('remove', { id });
  assert.equal(again.store.getFeedStatus(source), null);
  await again.store.flush();
  await again.store.close();
});

test('without a mail account, mail is no source and no failure', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir });
  t.after(() => store.close());
  const running = await startModules([createMailModule({ credentials: fakeCredentials() })], { dataDir, store, doors: openDoors(store), now: () => T, readConfig: async () => ({}), getFeeds: async () => [], fetchFn: async () => {}, onWarning: assert.fail });
  assert.deepEqual(running.checkSources([]), []);
  await running.stop();
});

test('the page, the list for agents and a restart give the same answer', async (t) => {
  const app = await launch(t, { pages: { ...PAGES(), [BETA.url]: { status: 500, body: '' } } });
  const page = await app.openPage();
  assert.equal(describeChecks(page.state().server.checks), '2 sources wait for their first check: Alpha Daily, Beta Weekly.');
  await page.refresh();
  assert.match(describeChecks(page.state().server.checks), /^1 source could not be checked: Beta Weekly\. The other one was checked at \d\d:\d\d\.$/);

  const { data, outside } = await connect(t, app.dataDir).call('list_sources');
  assert.deepEqual(data.checks.map(({ source, state }) => [source, state]), [['Beta Weekly', 'failed'], ['Alpha Daily', 'ok']]);
  assert.match(data.checks[0].problem, /500/);
  assert.equal(data.checks[0].lastSuccess, 'never');
  assert.match(outside, /1 source could not be checked\. The other one was checked at/);
  assert.doesNotMatch(outside, /Beta Weekly/, 'names come from outside');

  await app.close();
  const later = await (await launch(t, { dataDir: app.dataDir })).openPage();
  assert.deepEqual(later.state().server.checks.map(({ title, state: kind }) => [title, kind]), [['Alpha Daily', 'ok'], ['Beta Weekly', 'failed']]);
});
