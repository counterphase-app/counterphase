/** Sorting status contract: finishedAt, the person's learning pause, the reason after an unusable answer, the next source check. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createCalls } from '../server/modules/ai/calls.mjs';
import { titleHash } from '../server/modules/ai/order.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createAsk } from '../server/modules/ai/jobs.mjs';
import { createLimits } from '../server/modules/ai/limits.mjs';
import { nextCheckAt } from '../server/source-checks.mjs';
import { CLAUDE, FEED, setUp, T0, until } from './server-ai-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const MINUTE = 60_000;
const person = { name: 'person' };

test('a done Feed sorting job says when it finished', { timeout: 60_000 }, async (t) => {
  const env = await setUp(t, { config: { ai: CLAUDE } });
  const running = await env.start();
  await running.add(1, 2, 3);
  await until(() => running.status(person).sortingJobs.feed.state === 'done', 'done');
  const feed = running.status(person).sortingJobs.feed;
  assert.equal(feed.sorted, 3);
  assert.equal(feed.finishedAt, env.clock.at, 'the end of the last request, by the server clock');
});

test('a failed Feed retry stops counting as pending while another item represents its story', () => {
  const now = () => T0;
  const lead = { id: 'lead', title: 'New ferry reopened', kind: 'reading', status: 'active', at: now(), isHere: true };
  const copy = { ...lead, id: 'copy', title: 'Ferry back in service' };
  const items = new Map([[lead.id, lead], [copy.id, copy]]);
  const finished = {};
  const desk = {
    now, abort: new AbortController(), store: {}, config: {}, groups: { leads: new Map([[copy.id, lead.id]]) },
    items: { listAll: () => items, getItem: (id) => items.get(id) },
    data: { finished, results: {
      [lead.id]: { state: 'ok', at: now(), score: 80, titleHash: titleHash(lead.title) },
      [copy.id]: { state: 'failed', at: now(), retryAt: now() - 1, titleHash: titleHash(copy.title) },
    } },
    limits: { provider: () => ({ supported: true, label: 'Codex' }), pauseOf: () => null },
  };
  const counts = () => {
    const { sorted, pending, total } = createCalls(desk).job();
    return { sorted, pending, total };
  };
  assert.deepEqual(counts(), { sorted: 1, pending: 0, total: 1 });
  finished[lead.id] = now();
  assert.deepEqual(counts(), { sorted: 1, pending: 1, total: 2 });
});

test('Intelligence held by the person’s learning pause: until a time, or until they go on', { timeout: 60_000 }, async (t) => {
  // Sorted without summaries, so the visible items wait for Intelligence.
  const env = await setUp(t, { config: { ai: CLAUDE }, replies: { claude: ({ prompt }) => ({ text: JSON.stringify({ items: JSON.parse(prompt).items?.map(({ n }) => ({ n, importance: 80 })) || [] }) }) } });
  const running = await env.start();
  await running.add(1, 2);
  await until(() => running.status(person).sortingJobs.feed.state === 'done', 'sorted');
  const resumesAt = T0 + 3 * 60 * MINUTE;
  await running.call('POST /api/ai/learning/pause', { until: resumesAt });
  let intelligence = running.status(person).sortingJobs.intelligence;
  assert.deepEqual([intelligence.state, intelligence.reason, intelligence.resumesAt], ['held', 'learning_paused', resumesAt]);
  await running.call('POST /api/ai/learning/pause', { until: null });
  intelligence = running.status(person).sortingJobs.intelligence;
  assert.deepEqual([intelligence.state, intelligence.reason, intelligence.resumesAt], ['held', 'learning_paused', null]);
  await running.call('POST /api/ai/learning/off', { off: true });
  intelligence = running.status(person).sortingJobs.intelligence;
  assert.deepEqual([intelligence.state, intelligence.reason], ['off', 'learning_off'], 'learning switched off stays off');
});

test('an unusable answer leaves the model available, while a provider rate limit is lane-specific', async () => {
  const at = T0;
  const ai = { key: 'claude:default', account: 'claude', label: 'Claude Code', supported: true };
  const desk = { now: () => at, data: {}, config: { ai }, describe: () => ai, meter: { heldBy: () => null, overBudget: () => null } };
  desk.limits = createLimits(desk);
  desk.limits.pauseAfter(ai, new AiError('unusable', 'Claude Code stopped before it finished its answer.'));
  assert.equal(desk.limits.pauseOf('read'), null);
  desk.limits.pauseAfter(ai, new AiError('limit', 'Too many requests.', { until: at + MINUTE }), { job: 'mail' });
  assert.equal(desk.limits.pauseOf('read'), null);
  const ask = createAsk(desk);
  await assert.rejects(ask('mail', { prompt: '{}' }), { kind: 'limit', reason: 'rate_limit', until: at + MINUTE });
});

test('the next source check is the earliest due time, never in the past', () => {
  const at = T0;
  assert.equal(nextCheckAt([], at), null);
  assert.equal(nextCheckAt([null], at), at, 'never checked: due now');
  assert.equal(nextCheckAt([{ lastAttemptAt: at - MINUTE, nextAttemptAt: at + 20 * MINUTE }, { lastAttemptAt: at - MINUTE, nextAttemptAt: at + 5 * MINUTE }], at), at + 5 * MINUTE);
  assert.equal(nextCheckAt([{ lastAttemptAt: at - MINUTE, nextAttemptAt: at + 5 * MINUTE, cacheUntil: at + 9 * MINUTE }], at), at + 9 * MINUTE, 'a cache time holds it');
  assert.equal(nextCheckAt([{ lastAttemptAt: at - MINUTE, nextAttemptAt: at - 5 * MINUTE }], at), at, 'overdue: now');
});

test('the person’s snapshot says when the next source is checked; the agents’ does not', { timeout: 60_000 }, async (t) => {
  const next = Date.now() + 25 * MINUTE;
  const app = await openReaders(t, {
    feeds: [FEED],
    seed: async (store) => store.recordFetch(FEED.url, [], { lastAttemptAt: Date.now() - MINUTE, lastSuccessAt: Date.now() - MINUTE, nextAttemptAt: next, failures: 0, error: null }),
  });
  const { body } = await app.person('/api/items');
  assert.equal(body.nextCheckAt, next);
  const { body: theirs } = await app.agent('/api/items');
  assert.equal(theirs.nextCheckAt, undefined);
});
