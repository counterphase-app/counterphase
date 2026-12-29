/** The sorting pipeline: separate pools, the first day, honest status, retries and the first Brief. Synthetic data and fake providers only. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { AI_ATTEMPTS_TABLE, createAllowance, JEV_DAILY_ITEM_CEILING, openAttempts } from '../server/modules/ai/attempts.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createFrontPage } from '../server/modules/ai/front-page.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { createEditions, FIRST_EDITION_WAIT_MS } from '../server/modules/brief/editions.mjs';
import { CLAUDE, FEED, settle, setUp, until as untilShort } from './server-ai-helpers.mjs';

/** Like `until`, with room for a long backlog. */
async function until(check, what = 'condition', ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${what}`);
}
void untilShort;

const HOUR = 3_600_000;
const JEV = { type: 'decision', provider: 'jev' };
const CLI = { account: 'claude', key: 'claude:default', label: 'Claude Code' };
const JEV_AI = { account: 'jev', key: 'jev', label: 'Jev', decision: true };
const auto = (job = 'read') => ({ job, role: 'sorting', origin: 'automatic' });

function ledger(t, { at, limit = 144, pace = false, firstDay = false }) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(AI_ATTEMPTS_TABLE);
  const attempts = openAttempts(db, (work) => work());
  const clock = { at };
  const allowance = createAllowance({ attempts, level: () => ({ preset: 'custom', limit }), now: () => clock.at, dayOf, pace, firstDay: () => firstDay });
  return { attempts, allowance, clock };
}

/** Jev over a stubbed fetch: one item per request, with a short delay to see concurrency. Nothing leaves this process. */
function fakeJev(t, { fail = () => null } = {}) {
  const seen = { calls: 0, inFlight: 0, most: 0 };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
    const body = JSON.parse(options.body);
    seen.calls += 1;
    const n = seen.calls;
    seen.inFlight += 1;
    seen.most = Math.max(seen.most, seen.inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 2));
      const problem = fail(n);
      if (problem) return problem;
      const probabilities = Object.fromEntries(Object.keys(body.questions.priority.criteria).map((key, i) => [key, Number(i === 1)]));
      return Response.json({ answers: { priority: { probabilities } }, usage: { input_tokens: 100, output_tokens: 4 } });
    } finally {
      seen.inFlight -= 1;
    }
  });
  return seen;
}

async function withJev(t, { items = 0, usageLevel = { preset: 'custom', limit: 24 }, fail, replies } = {}) {
  const seen = fakeJev(t, { fail });
  const env = await setUp(t, { config: { ai: CLAUDE }, replies });
  const running = await env.start();
  await running.call('POST /api/ai/key', { provider: 'jev', key: 'synthetic-key' });
  await running.call('POST /api/ai/choices', { use: 'read', choice: JEV });
  await running.call('POST /api/ai/settings', { usageLevel });
  if (items) {
    // A new feed starts with its latest 25 entries; later fetches add everything.
    await running.add(1);
    const numbers = Array.from({ length: items - 1 }, (_, i) => i + 2);
    for (let i = 0; i < numbers.length; i += 300) await running.add(...numbers.slice(i, i + 300));
  }
  return { ...env, running, seen };
}

test('a Jev backlog of 900 items is sorted at once, a few at a time, outside the subscription total, with tokens metered', { timeout: 120_000 }, async (t) => {
  const { running, seen, store, asked } = await withJev(t, { items: 900 });
  await until(() => running.status({ name: 'person' }).sortingJobs?.feed?.state === 'done' && seen.calls >= 900);
  await running.drain();
  const feed = running.status({ name: 'person' }).sortingJobs.feed;
  assert.deepEqual([feed.sorted, feed.total, feed.pending, feed.sorter], [900, 900, 0, 'Jev']);
  assert.equal(seen.calls, 901, 'one key check, then one request per item, each item once');
  assert.ok(seen.most > 1 && seen.most <= 4, `bounded concurrency, saw ${seen.most}`);
  assert.deepEqual(feed.allowance, { pool: 'decision', used: 900, limit: JEV_DAILY_ITEM_CEILING });
  const choices = await running.call('GET /api/ai/choices');
  // Jev gives a rank only, so what each item is about is asked of the writer afterwards, for learning. Nothing else counts there.
  assert.equal(choices.daily.used, asked.filter(({ isLabels }) => isLabels).length, 'sorting leaves the subscription total of 24 alone');
  assert.deepEqual(choices.daily.sorting, { pool: 'decision', label: 'Jev', used: 900, limit: JEV_DAILY_ITEM_CEILING });
  assert.equal(asked.filter(({ isLabels }) => !isLabels).length, 0, 'the writer was not asked to sort');
  const item = running.decorate(store.listItems([FEED]), { name: 'person' })[0];
  assert.equal(item.sortState, 'model');
  assert.ok(Number.isFinite(item.sortedByAgentAt));
  const usage = (await running.call('GET /api/ai/status')).status.usage;
  const sorting = usage.uses.find(({ use }) => use === 'sorting').today;
  // The requests for labels count under sorting too, on the writer's plan and without a price.
  const labels = asked.filter(({ isLabels }) => isLabels).length;
  assert.equal(sorting.calls, 900 + labels, 'every Jev request is metered');
  assert.ok(sorting.tokens >= 900 * 104, 'with its tokens');
  assert.ok(sorting.cost >= 900 * 100 * 0.042 / 1e6 - 1e-9, 'at its price per million input tokens');
});

test('Jev has its own daily item ceiling, and a provider rate limit backs off', async (t) => {
  const { allowance } = ledger(t, { at: new Date(2026, 11, 20, 9).getTime(), limit: 24 });
  for (let i = 0; i < JEV_DAILY_ITEM_CEILING; i += 1) assert.equal(allowance.reserve(auto(i % 2 ? 'mail' : 'read'), JEV_AI).ok, true);
  const refused = allowance.reserve(auto(), JEV_AI);
  assert.deepEqual([refused.ok, refused.reason, refused.pool], [false, 'limit', 'decision']);
  assert.equal(allowance.usedToday(), 0);
  assert.equal(allowance.reserve(auto(), CLI).ok, true, 'the subscription total is separate');
  assert.equal(allowance.reserve(auto(), { ...JEV_AI, account: 'gliner', label: 'GLiNER' }).ok, true, 'GLiNER is local and unlimited');

  let limited = 0;
  const { running, seen } = await withJev(t, { items: 3, fail: (n) => (n === 2 ? (limited += 1, new Response('{}', { status: 429, headers: { 'retry-after': '120' } })) : null) });
  await until(() => limited === 1, 'the rate limit');
  await settle(100);
  const feed = running.status({ name: 'person' }).sortingJobs.feed;
  assert.equal(feed.state, 'held');
  assert.equal(feed.reason, 'rate_limit');
  assert.ok(feed.resumesAt >= feed.resumesAt && Number.isFinite(feed.resumesAt));
  const before = seen.calls;
  await settle(200);
  assert.equal(seen.calls, before, 'no more requests while held');
});

test('a subscription CLI keeps the daily total of 144 and the paced release after the first day', (t) => {
  const nine = new Date(2026, 11, 20, 1).getTime();
  const { allowance } = ledger(t, { at: nine, limit: 144 });
  let ok = 0;
  for (let i = 0; i < 200; i += 1) ok += allowance.reserve(auto(), CLI).ok ? 1 : 0;
  assert.equal(ok, 144);
  assert.equal(allowance.reserve(auto(), CLI).reason, 'limit');

  const paced = ledger(t, { at: nine, limit: 144, pace: true });
  let released = 0;
  for (let i = 0; i < 200; i += 1) released += paced.allowance.reserve(auto(), CLI).ok ? 1 : 0;
  assert.equal(released, Math.ceil(144 * (0.25 + 0.75 / 24)));
  const held = paced.allowance.reserve(auto(), CLI);
  assert.equal(held.reason, 'pace');
  assert.ok(held.resumesAt > nine && held.resumesAt <= new Date(2026, 11, 21).getTime());
  assert.equal(paced.allowance.isPaced(CLI), true);
});

test('on the first day the whole total is available at once, and scheduled editions keep a reserve', (t) => {
  const early = new Date(2026, 11, 20, 1).getTime();
  const { allowance } = ledger(t, { at: early, limit: 144, pace: true, firstDay: true });
  let sorted = 0;
  for (let i = 0; i < 200; i += 1) sorted += allowance.reserve(auto(i % 2 ? 'mail' : 'read'), CLI).ok ? 1 : 0;
  assert.equal(sorted, 138, 'no pacing; six places stay for the Brief');
  assert.equal(allowance.isPaced(CLI), false);
  for (let i = 0; i < 6; i += 1) assert.equal(allowance.reserve({ job: 'brief', role: 'intelligence', origin: 'automatic' }, CLI).ok, true);
  assert.equal(allowance.reserve({ job: 'brief', role: 'intelligence', origin: 'automatic' }, CLI).reason, 'limit');
});

test('sorting held for pacing is reported as held, keeps waiting and is never shown as sorted', async (t) => {
  const clock = { at: new Date(2026, 11, 13).getTime() };
  const env = await setUp(t, { config: { ai: CLAUDE }, clock, options: { paceAllowance: true } });
  const running = await env.start();
  await settle();
  clock.at += 24 * HOUR;
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'custom', limit: 4 } });
  await running.add(1);
  await until(() => env.asked.length === 1);
  await running.drain();
  await running.add(2, 3, 4);
  await until(() => running.status({ name: 'person' }).sortingJobs.feed.state === 'held');
  const status = running.status({ name: 'person' });
  const feed = status.sortingJobs.feed;
  assert.deepEqual([feed.reason, feed.sorted, feed.pending, feed.total, feed.sorter], ['pace', 1, 3, 4, 'Claude Code']);
  assert.ok(feed.resumesAt > clock.at);
  assert.equal(status.waiting, 3, 'held work is still waiting');
  const states = Object.fromEntries(running.decorate(env.store.listItems([FEED]), { name: 'person' }).map(({ title, sortState }) => [title, sortState]));
  assert.deepEqual(states, { 'Post 1': 'model', 'Post 2': 'provisional', 'Post 3': 'provisional', 'Post 4': 'provisional' });
  assert.equal(running.decorate(env.store.listItems([FEED]), { name: 'agents' })[0].sortState, undefined, 'never through the agents door');
});

test('a Feed item whose request failed is retried twice with backoff, then left', async (t) => {
  let bad = Infinity;
  const env = await setUp(t, { config: { ai: CLAUDE }, replies: { claude: () => (bad-- > 0 ? { text: 'not json at all' } : undefined) } });
  const running = await env.start();
  await running.add(1);
  await until(() => env.asked.length === 1);
  await running.drain();
  await settle();
  assert.equal(env.asked.length, 1, 'waits for its backoff');
  for (let i = 0; i < 6; i += 1) {
    env.clock.at += 2 * HOUR;
    await settle(80);
    await running.drain();
  }
  assert.equal(env.asked.length, 3, 'one request and two retries');
  const feed = running.status({ name: 'person' }).sortingJobs.feed;
  assert.deepEqual([feed.failed, feed.pending], [1, 0]);
  assert.equal(running.decorate(env.store.listItems([FEED]), { name: 'person' })[0].sortState, 'skipped');

  // A retry that works is kept.
  bad = 1;
  await running.add(2);
  await until(() => env.asked.length === 4);
  env.clock.at += 2 * HOUR;
  await until(() => env.asked.length === 5);
  await running.drain();
  const post2 = running.decorate(env.store.listItems([FEED]), { name: 'person' }).find(({ title }) => title === 'Post 2');
  assert.equal(post2.sortState, 'model');
});

function editionsFixture(t, progress) {
  const at0 = new Date(2026, 11, 18, 8).getTime();
  const items = [{ id: 'r', kind: 'reading', status: 'active', title: 'Ferry', gist: 'The ferry will run later.', extra: {} }];
  const d = { at: at0, calls: 0, saved: {}, progress };
  const ctx = {
    now: () => d.at, store: { touch() {} }, canWriteEdition: () => true,
    doors: { agents: { getItem: (id) => items.find((item) => item.id === id) } },
    listView: async () => items,
    sortingProgress: () => d.progress,
    askAi: async (_job, request) => {
      d.calls += 1;
      request.onDispatch();
      return { text: JSON.stringify({ sections: [{ section: 'news', text: 'The ferry will run later.', items: [1] }] }) };
    },
  };
  d.worker = createEditions(ctx, d.saved, async () => {});
  t.after(() => d.worker.stop());
  d.run = async () => { d.worker.wake(); await d.worker.finished(); return d.worker.read(); };
  return d;
}

test('the first Brief waits for the newest 48 hours to be sorted, then writes', async (t) => {
  const d = editionsFixture(t, { firstDay: true, settled: false, feed: { sorted: 2, total: 10 }, mail: { sorted: 1, total: 5 } });
  let read = await d.run();
  assert.equal(d.calls, 0);
  assert.deepEqual([read.state, read.firstRun.state, read.firstRun.sorted, read.firstRun.total], ['waiting', 'waitingForSorting', 3, 15]);
  assert.deepEqual(read.firstRun.feed, { sorted: 2, total: 10 });
  d.at += 60_000;
  d.progress = { firstDay: true, settled: true, feed: { sorted: 10, total: 10 }, mail: { sorted: 5, total: 5 } };
  read = await d.run();
  assert.equal(d.calls, 1);
  assert.equal(read.state, 'ready');
  assert.equal(read.firstRun, undefined, 'only until the first edition is written');
});

test('the first Brief writes with what exists at the four-minute ceiling', async (t) => {
  const d = editionsFixture(t, { firstDay: true, settled: false, feed: { sorted: 1, total: 700 } });
  await d.run();
  d.at += FIRST_EDITION_WAIT_MS - 1000;
  assert.equal((await d.run()).firstRun.state, 'waitingForSorting');
  assert.equal(d.calls, 0);
  d.at += 1000;
  const read = await d.run();
  assert.equal(d.calls, 1, 'written at the ceiling');
  assert.equal(read.state, 'ready');
  // Later editions never wait.
  d.at = new Date(2026, 11, 18, 12, 30).getTime();
  await d.run();
  assert.equal(d.calls, 2);
});

test('the first front page is chosen again once the first sorting pass is done, unless it was used', () => {
  const at = new Date(2026, 11, 18, 8).getTime();
  const entry = (id, rank) => ({ id, title: id, kind: 'reading', source: `s${id}`, rank, rankWithout: rank, publishedAt: at - 60_000, sources: 1, isActive: true, isOpen: true, isUnread: true });
  let settled = false;
  let commits = 0;
  const data = { page: null, arrived: [] };
  const page = createFrontPage({
    data, now: () => at, settleMs: 0, topics: () => [], lastAddedAt: () => 0, hasTriedAllFeeds: () => true,
    canBeScored: () => true, onCommit: () => { commits += 1; }, onWaiting() {},
    isFirstRun: () => true, firstPassSettled: () => settled,
  });
  page.update([entry('a', 10), entry('b', 5)]);
  assert.equal(commits, 1);
  assert.equal(data.page.firstRun, true);
  page.update([entry('a', 10), entry('b', 5)]);
  assert.equal(commits, 1, 'not again before the pass');
  settled = true;
  page.update([entry('a', 1), entry('b', 50), entry('c', 40)]);
  assert.equal(commits, 2);
  assert.equal(data.page.repickedAfterSorting, true);
  assert.equal(data.page.firstRun, undefined);
  page.update([entry('a', 1), entry('b', 50)]);
  assert.equal(commits, 2, 'only once');
});

test('Intelligence reviews what is seen first between sorting rounds and is its own job', { timeout: 60_000 }, async (t) => {
  const { running, asked, seen } = await withJev(t, { items: 40, replies: {
    claude({ systemPrompt, prompt }) {
      if (!systemPrompt.startsWith('Review which items')) return undefined;
      const items = JSON.parse(prompt).items.map(({ n, text }) => ({ n, evidence: text, delta: 1 }));
      return { text: JSON.stringify({ items }) };
    },
  } });
  await running.call('POST /api/ai/settings', { experienceLimit: 8 });
  await until(() => asked.some(({ titles }) => titles === undefined) || running.status({ name: 'person' }).sortingJobs.feed.state === 'done');
  await until(() => running.status({ name: 'person' }).sortingJobs.feed.state === 'done');
  await running.drain();
  await settle(100);
  const intelligence = running.status({ name: 'person' }).sortingJobs.intelligence;
  assert.equal(intelligence.model, 'Claude Code');
  assert.equal(intelligence.source, 'review');
  assert.ok(intelligence.visible > 0 && intelligence.visible <= 12, JSON.stringify(intelligence));
  assert.ok(intelligence.covered > 0, 'visible items got Intelligence output');
  assert.equal(intelligence.allowance.limit, 8);
  assert.ok(intelligence.allowance.used >= 1);
  assert.ok(['done', 'queued', 'working', 'limit'].includes(intelligence.state));
  assert.ok(seen.calls >= 40);
});

test('Intelligence through the same model as sorting reports sorting as its source', async (t) => {
  const env = await setUp(t, { config: { ai: CLAUDE } });
  const running = await env.start();
  await running.add(1, 2);
  await until(() => running.status({ name: 'person' }).sortingJobs.feed.state === 'done');
  const intelligence = running.status({ name: 'person' }).sortingJobs.intelligence;
  assert.deepEqual([intelligence.source, intelligence.state, intelligence.covered, intelligence.visible], ['sorting', 'done', 2, 2]);
});

test('the daily limit refusal carries its reset time', (t) => {
  const at = new Date(2026, 11, 20, 15).getTime();
  const { allowance } = ledger(t, { at, limit: 1 });
  assert.equal(allowance.reserve(auto(), CLI).ok, true);
  const refused = allowance.reserve(auto(), CLI);
  assert.equal(refused.resumesAt, new Date(2026, 11, 21).getTime());
  const err = new AiError('limit', 'x', { daily: true, reason: 'limit', pool: 'subscription', until: refused.resumesAt });
  assert.equal(err.pool, 'subscription');
});
