/** Unsure decisions, request size and request timeouts. Synthetic data and fake providers only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_AGENT_TIMEOUT_MS, timeoutForItems } from '../server/modules/ai/agent-first.mjs';
import { decisionProvider, DECISION_THRESHOLD } from '../server/modules/ai/decide.mjs';
import { ANSWER_SCHEMA, buildPrompt, itemText, SYSTEM_PROMPT } from '../server/modules/ai/prompt.mjs';
import { estimateTokens, LOCAL_INPUT_TOKENS, maxInputTokensOf, maxItemsOf, packBatch } from '../server/modules/ai/pack.mjs';
import { CLAUDE, FEED, settle, setUp } from './server-ai-helpers.mjs';

async function until(check, what = 'condition', ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${what}`);
}

/** Jev over a stubbed fetch. `pick(text)` gives `[label, confidence]` for the item. Nothing leaves this process. */
function fakeJev(t, pick) {
  const seen = { calls: 0 };
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    seen.calls += 1;
    const keys = Object.keys(body.questions.priority.criteria);
    let state = {};
    try { state = JSON.parse(body.state); } catch { /* The key check sends no item. */ }
    const one = state.items?.[0] || state.mails?.[0] || {};
    const [label, confidence] = one.title ? pick(one.title) : [keys[0], 1];
    const rest = (1 - confidence) / (keys.length - 1);
    const probabilities = Object.fromEntries(keys.map((key) => [key, key === label ? confidence : rest]));
    return Response.json({ answers: { priority: { probabilities } }, usage: { input_tokens: 100, output_tokens: 4 } });
  });
  return seen;
}

async function askJev(t, input, label, confidence) {
  fakeJev(t, () => [label, confidence]);
  const jev = decisionProvider('jev', { get: async () => 'synthetic-key' });
  const { text } = await jev.ask({ prompt: JSON.stringify(input), signal: new AbortController().signal });
  t.mock.restoreAll();
  return JSON.parse(text).items[0];
}

test('a decision below the threshold is unsure, and confident decisions can lower as well as raise', async (t) => {
  const feed = { interests: ['gardens'], items: [{ title: 'A garden opens', text: 'The council opened a garden.' }] };
  const mail = { mails: [{ title: 'Your receipt', text: 'Thank you for the order.' }] };
  assert.equal(DECISION_THRESHOLD, 0.6);
  assert.deepEqual(await askJev(t, feed, 'priority', 0.59), { n: 1, importance: 50, unsure: true });
  assert.deepEqual(await askJev(t, feed, 'priority', 0.9), { n: 1, importance: 90 });
  assert.deepEqual(await askJev(t, feed, 'relevant', 0.9), { n: 1, importance: 45 }, 'Standard and More show it, Just the essentials does not');
  assert.deepEqual(await askJev(t, feed, 'routine', 0.9), { n: 1, importance: 20 }, 'lowered: Lower priority');
  assert.deepEqual(await askJev(t, feed, 'promotion', 0.9), { n: 1, importance: 10 }, 'lowered: Lower priority');
  assert.deepEqual(await askJev(t, mail, 'routine', 0.3), { n: 1, rank: 50, lane: 'recent', unsure: true });
  assert.deepEqual(await askJev(t, mail, 'action', 0.8), { n: 1, rank: 90, lane: 'matters' });
  assert.deepEqual(await askJev(t, mail, 'reading', 0.8), { n: 1, rank: 65, lane: 'reading' });
  assert.deepEqual(await askJev(t, mail, 'routine', 0.8), { n: 1, rank: 40, lane: 'held', category: 'notification' }, 'held');
  assert.deepEqual(await askJev(t, mail, 'promotion', 0.8), { n: 1, rank: 15, lane: 'held', category: 'promotion' }, 'held');
});

test('unsure Feed items are provisional, not sorted, and Intelligence looks at them right after the visible set and settles them', { timeout: 60_000 }, async (t) => {
  // Odd posts are unsure, even posts are confidently relevant.
  const seen = fakeJev(t, (title) => (Number(title.split(' ')[1]) % 2 ? ['priority', 0.4] : ['relevant', 0.9]));
  const gate = Promise.withResolvers();
  const reviews = [];
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      async claude(request) {
        if (!request.systemPrompt.startsWith('Review which items')) return undefined;
        const { items } = JSON.parse(request.prompt);
        reviews.push(items.map(({ title, firstSort }) => ({ title, unsure: firstSort.unsure === true })));
        await gate.promise;
        return { text: JSON.stringify({ items: items.map(({ n, text }) => ({ n, evidence: text.slice(0, 60), delta: 0 })) }) };
      },
    },
  });
  const running = await env.start();
  await running.call('POST /api/ai/key', { provider: 'jev', key: 'synthetic-key' });
  await running.call('POST /api/ai/choices', { use: 'read', choice: { type: 'decision', provider: 'jev' } });
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'custom', limit: 24 }, experienceLimit: 24 });
  await running.add(...Array.from({ length: 24 }, (_, i) => i + 1));
  await running.add(...Array.from({ length: 6 }, (_, i) => i + 25));
  const person = () => running.status({ name: 'person' }).sortingJobs;
  await until(() => person().feed.state === 'done' && seen.calls >= 31, 'sorting');

  const feed = person().feed;
  assert.deepEqual([feed.sorted, feed.unsure, feed.total, feed.pending], [15, 15, 30, 0], 'unsure items are not counted as sorted');
  const items = () => running.decorate(env.store.listItems([FEED]), { name: 'person' });
  const post = (n) => items().find(({ title }) => title === `Post ${n}`);
  assert.deepEqual([post(1).sortState, post(1).sortNote, post(1).sortedByAgentAt], ['provisional', 'unsure', undefined]);
  assert.deepEqual([post(2).sortState, post(2).sortNote], ['model', undefined]);
  const agentView = JSON.stringify(running.decorate(env.store.listItems([FEED]), { name: 'agents' }));
  assert.ok(!agentView.includes('sortNote'), 'the agents door never sees it');
  assert.ok(person().intelligence.unsure > 0, 'unsure items wait for Intelligence');
  assert.notEqual(person().intelligence.state, 'done');

  gate.resolve();
  await until(() => person().feed.unsure === 0 && person().intelligence.unsure === 0, 'Intelligence settles the unsure items');
  await running.drain();
  assert.equal(person().feed.sorted, 30);
  assert.deepEqual([post(1).sortState, post(1).sortNote], ['model', undefined]);

  // Visible items first, then every unsure item, and only then the confident items outside the visible set.
  const order = reviews.flat();
  const lastUnsure = order.findLastIndex(({ unsure }) => unsure);
  const outside = ['Post 26', 'Post 28', 'Post 30'].map((title) => order.findIndex((one) => one.title === title)).filter((index) => index >= 0);
  // A review that got no answer in time leaves its unsure items to be looked at again.
  assert.equal(new Set(order.filter(({ unsure }) => unsure).map(({ title }) => title)).size, 15);
  assert.ok(outside.every((index) => index > lastUnsure), JSON.stringify(order.map(({ title }) => title)));
});

test('a subscription request carries 10 full-length Feed items, and a local model keeps its smaller bound', () => {
  const body = 'The council approved a new public garden near the harbour after a long debate. '.repeat(40);
  const items = Array.from({ length: 12 }, (_, n) => ({ kind: 'reading', source: 'Example News', title: `Report ${n} on the garden plan`, text: itemText({ body }) }));
  const known = { interests: ['gardens', 'local politics'], less: [], goals: [] };
  const serialise = (list) => `${SYSTEM_PROMPT}\n${JSON.stringify(ANSWER_SCHEMA)}\n${buildPrompt(list, known)}`;
  const cli = { batch: 10, isLocal: false };
  const cliPacked = packBatch(items, serialise, { maxItems: maxItemsOf(cli), maxInputTokens: maxInputTokensOf(cli) });
  assert.equal(cliPacked.batch.length, 10);
  assert.ok(estimateTokens(serialise(cliPacked.batch)) <= maxInputTokensOf(cli));
  // The earlier bound of 4,096 holds at most one such item with the longer, selective instructions (none since the
  // request gained age, byline and source treatment in b71fb266).
  assert.ok(packBatch(items, serialise, { maxItems: 8, maxInputTokens: 4096 }).batch.length <= 1);
  const local = { batch: 4, isLocal: true };
  const localPacked = packBatch(items, serialise, { maxItems: maxItemsOf(local), maxInputTokens: maxInputTokensOf(local) });
  assert.equal(localPacked.batch.length, 4);
  assert.ok(estimateTokens(serialise(localPacked.batch)) <= LOCAL_INPUT_TOKENS);
  assert.equal(maxItemsOf({ batch: 1, decision: true }), 1, 'a decision sorter still takes one item');
});

test('the request timeout grows with its items: 12 s up to 4, 2 s per further item, at most 40 s', async (t) => {
  assert.equal(timeoutForItems(DEFAULT_AGENT_TIMEOUT_MS, 1), 12_000);
  assert.equal(timeoutForItems(DEFAULT_AGENT_TIMEOUT_MS, 4), 12_000);
  assert.equal(timeoutForItems(DEFAULT_AGENT_TIMEOUT_MS, 5), 14_000);
  assert.equal(timeoutForItems(DEFAULT_AGENT_TIMEOUT_MS, 8), 20_000);
  assert.equal(timeoutForItems(DEFAULT_AGENT_TIMEOUT_MS, 10), 24_000);
  assert.equal(timeoutForItems(DEFAULT_AGENT_TIMEOUT_MS, 30), 40_000);

  // Feed: with a 300 ms base, a 400 ms answer times out for one item and arrives in time for ten.
  let slow = 0;
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    options: { agentTimeoutMs: 300 },
    replies: {
      async claude({ signal }) {
        slow += 1;
        // Like a CLI, it stops when the request is given up.
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 400);
          signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        });
        return undefined;
      },
    },
  });
  const running = await env.start();
  await running.add(1);
  await until(() => slow === 1, 'the first request');
  await settle(500);
  await running.drain();
  assert.equal(running.decorate(env.store.listItems([FEED]), { name: 'person' })[0].sortState, 'provisional', 'one item: timed out, kept for a retry');
  await running.add(...Array.from({ length: 10 }, (_, i) => i + 2));
  await until(() => running.decorate(env.store.listItems([FEED]), { name: 'person' }).filter(({ sortState }) => sortState === 'model').length >= 10, 'ten items in one request');
});
