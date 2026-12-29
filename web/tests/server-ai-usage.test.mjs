import test from 'node:test';
import assert from 'node:assert/strict';

import { AiError } from '../server/modules/ai/errors.mjs';
import { CLAUDE, entry, FEED, good, ok, OLLAMA, OPENAI, setUp, settle, T0, until } from './server-ai-helpers.mjs';

const HOUR = 3_600_000;
const OPUS = { type: 'api', provider: 'anthropic', model: 'claude-opus-5-5' };

/** The person opens an item and keeps it open. */
async function open(running, store, number) {
  const { id } = store.listItems([FEED]).find(({ title }) => title === `Post ${number}`);
  const ask = () => running.call('POST /api/ai/summary', { id, viewer: 'viewer-1' });
  await until(async () => ['done', 'none', 'paused'].includes((await ask()).state));
  return (await ask()).state;
}

test('the background stops before the allowance of a plan is used, the person goes on, and it starts again after the reset', async (t) => {
  let windows = [{ name: 'session', used: 0.91, resetsAt: T0 + 3 * HOUR }, { name: 'week', used: 0.4, resetsAt: T0 + 90 * HOUR }];
  let reads = 0;
  const { asked, start, clock, store } = await setUp(t, { config: { ai: CLAUDE }, options: { readClaude: async () => { reads += 1; return windows; } } });
  const running = await start();
  await running.add(1, 2, 3);
  await until(() => running.status().state === 'paused');
  assert.match(running.status().message, /^Your Claude subscription has used 91% of this session’s allowance, and Counterphase stops at 75% by default so it never uses it all\. Background work is paused\. It goes on at /);
  assert.equal(running.status().reason, 'usage_pause');
  const { writerPause } = await import('../src/shared/modelActivity.js');
  const { roles } = running.status({ name: 'person' });
  assert.equal(roles.intelligence.available, true);
  assert.equal(roles.writer.resumesAt, T0 + 3 * HOUR);
  assert.match(writerPause(roles), /Brief writing paused\. Your Claude subscription has used 91% of this session’s allowance, and Counterphase stops at 75% by default so it never uses it all\. It resumes /);
  assert.equal(running.status({ name: 'agents' }).roles, undefined);
  assert.equal(running.status().notice, undefined, 'a planned pause is not a provider failure');
  assert.equal(asked.length, 0, 'it looked before it asked');
  assert.equal(await open(running, store, 1), 'done');
  assert.equal(asked.length, 1, 'what the person opens goes on');
  const { ais: [claude] } = running.status().usage;
  assert.deepEqual(claude.windows.map(({ name, leftShare }) => [name, leftShare.toFixed(2)]), [['session', '0.09'], ['week', '0.60']]);
  await settle();
  assert.equal(reads, 1, 'it is not asked all the time');

  clock.at += 3 * HOUR + 1000;
  windows = [{ name: 'session', used: 0.01, resetsAt: T0 + 8 * HOUR }, { name: 'week', used: 0.41, resetsAt: T0 + 90 * HOUR }];
  await running.add(1, 2, 3);
  await until(() => running.summaries().length === 3);
  assert.equal(asked.length, 2, 'the rest in one question, and the first not again');
});

test('a figure that is not given is missing, and an old one is not shown after its reset', async (t) => {
  let windows = null;
  const { start, clock, file } = await setUp(t, { config: { ai: CLAUDE, aiBackup: OLLAMA }, options: { readClaude: async () => { if (!windows) throw new Error('no'); return windows; } } });
  const running = await start();
  const usage = () => running.call('GET /api/ai/usage');
  const [claude, ollama] = (await usage()).ais;
  assert.deepEqual([claude.kind, claude.windows, claude.checkedAt], ['plan', undefined, undefined]);
  assert.deepEqual([ollama.kind, ollama.windows], ['local', undefined]);
  windows = [{ name: 'session', used: 0.5, resetsAt: T0 + HOUR }];
  assert.equal((await usage()).ais[0].windows, undefined, 'asked at most every ten minutes');
  clock.at += 11 * 60_000;
  assert.deepEqual((await usage()).ais[0].windows, [{ name: 'session', leftShare: 0.5, resetsAt: T0 + HOUR }]);
  windows = null;
  clock.at += HOUR;
  assert.equal((await usage()).ais[0].windows, undefined);
  await file.write({ ...(await file.read()), ai: { type: 'none' }, aiBackup: undefined });
  await until(() => running.status().usage.ais.length === 0);
});

test('what Counterphase used is counted by AI and by use, and stays after a restart', async (t) => {
  const { start, replies, clock } = await setUp(t, { config: { ai: CLAUDE } });
  replies.claude = (request) => ({ ...good(request), model: 'claude-sonnet-5-5', tokens: [1000, 200] });
  let running = await start();
  await running.add(1);
  await until(() => running.summaries().length === 1);
  replies.claude = () => { throw new AiError('temporary', 'No connection.'); };
  await running.add(2);
  await until(() => running.status({ name: 'person' }).sortingJobs.feed.reason === 'retry');
  const counted = () => { const { ais, uses } = running.status().usage; return [ais[0].month, uses[0].use, uses[0].today]; };
  const one = { calls: 1, tokens: 1200, cost: 0, estimated: 0 };
  assert.deepEqual(counted(), [one, 'sorting', one], 'a question that never arrived is not counted');
  const { history } = await running.call('GET /api/ai/usage');
  assert.equal(history.length, 31);
  const [{ inputTokens, outputTokens, totalTokens, byJob, cost, subscriptionEquivalent }] = history;
  assert.equal(cost, 0);
  assert.equal(subscriptionEquivalent, 0.004);
  assert.deepEqual([inputTokens, outputTokens, totalTokens], [1000, 200, 1200]);
  assert.ok(Object.values(byJob).some((row) => row.calls === 1));
  assert.ok(history.slice(1).every(({ calls }) => calls === 0));
  await running.stop();
  running = await start();
  assert.deepEqual(counted(), [one, 'sorting', one]);
  clock.at += 24 * HOUR;
  assert.deepEqual(counted(), [one, 'sorting', { calls: 0, tokens: 0, cost: 0, estimated: 0 }]);
});

test('the monthly amount: a warning at 80%, the background stops first, the rest is for the person, and it is never passed', async (t) => {
  // Opus costs $4 and $20 a million: the longest answer is $0.16.
  const { asked, start, replies, store, clock } = await setUp(t, { config: { ai: OPUS, aiBudget: { monthly: 10 } } });
  let tokens = [1_000_000, 200_000];
  replies.anthropic = (request) => ({ ...good(request), tokens });
  const running = await start();
  const budget = () => running.status().usage.budget;
  await running.add(1);
  await until(() => running.summaries().length === 1);
  assert.deepEqual([budget().spent.toFixed(2), budget().isNear], ['8.00', true]);
  tokens = [200_000, 5000];
  await running.add(2);
  await until(() => running.summaries().length === 2);
  assert.equal(budget().spent.toFixed(2), '8.90');
  await running.add(3, 4);
  await until(() => running.status().state === 'paused');
  assert.match(running.status().message, /Most of your monthly amount is used\. The rest is kept for what you ask\. It goes on at/);
  assert.equal(asked.length, 2);
  assert.equal(await open(running, store, 3), 'done');
  assert.equal(budget().spent.toFixed(2), '9.80');
  assert.equal(await open(running, store, 4), 'done');
  assert.equal(await open(running, store, 4), 'done');
  await running.add(5);
  assert.equal(await open(running, store, 5), 'paused');
  assert.equal(asked.length, 4);

  // More money, or a new month, and it goes on by itself.
  await running.call('POST /api/ai/budget', { monthly: 50 });
  await until(() => running.summaries().length === 5);
  await running.call('POST /api/ai/budget', { monthly: 10 });
  await running.add(6);
  await until(() => running.status().state === 'paused');
  clock.at = new Date(2027, 0, 2, 21).getTime();
  await store.recordFetch(FEED.url, [{ ...entry(7), publishedAt: clock.at - 1000 }], ok);
  await until(() => running.summaries().some(([title]) => title === 'Post 7'));
});

test('without an answer about the cost the longest answer is counted, and without a price a limit does not guess', async (t) => {
  const { asked, start, replies } = await setUp(t, { config: { ai: OPUS, aiBudget: { monthly: 1 } } });
  replies.anthropic = () => { throw new AiError('unusable', 'It took too long.'); };
  const running = await start();
  await running.add(1);
  await until(() => asked.length === 1 && running.status({ name: 'person' }).sortingJobs.feed.reason === 'retry');
  const { cost, estimated } = running.status().usage.ais[0].month;
  assert.ok(cost > 0.16 && cost < 0.2 && estimated === 1);

  const other = await setUp(t, { config: { ai: { ...OPENAI, model: 'gpt-new' }, aiBudget: { monthly: 1 } } });
  const second = await other.start();
  await second.add(1);
  await until(() => second.status().state === 'attention');
  assert.match(second.status().message, /does not know what gpt-new costs/);
  assert.deepEqual((await second.call('GET /api/ai/choices')).unpriced, [{ id: 'openai:gpt-new', model: 'gpt-new' }]);
  assert.equal(other.asked.length, 0);
  await second.call('POST /api/ai/budget', { prices: { 'openai:gpt-new': [1, 2] } });
  await until(() => second.summaries().length === 1);
  for (const bad of [{ monthly: -1 }, { monthly: '5' }, { prices: { x: 1 } }, { prices: { 'openai:x': [1] } }]) await assert.rejects(second.call('POST /api/ai/budget', bad), { code: 'invalid_request' });
});

test('a pause that an earlier version saved is checked afresh', async (t) => {
  const { start, store, asked } = await setUp(t, { config: { ai: CLAUDE } });
  let running = await start();
  await running.stop();
  const state = store.readRecords('ai_state');
  const { pauses, windows, ...progress } = state.progress;
  store.saveRecords({ ai_state: { ...state, progress: { ...progress, pause: { key: JSON.stringify(CLAUDE), until: T0 + HOUR, failures: 1, message: 'It was used up.' } } } });
  running = await start();
  await running.add(1);
  await until(() => asked.length > 0);
  assert.notEqual(running.status().state, 'paused');
});
