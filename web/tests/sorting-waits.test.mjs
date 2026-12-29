/**
 * A backlog is worked through while older items wait for catch-up, also when some of those are copies of one story,
 * which can't be sent on their own. Invented data and a stand-in model only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { CLAUDE, entry, FEED, ok, settle, setUp } from './server-ai-helpers.mjs';

const OTHER = { url: 'https://b.example/feed', title: 'Beta' };
const DAY = 86_400_000;

test('a copy of an old story never holds up what has just arrived, and Sort now starts no more than the next round', { timeout: 120_000 }, async (t) => {
  const sent = [];
  const env = await setUp(t, {
    config: { ai: CLAUDE, feeds: [FEED, OTHER] },
    context: { getFeeds: async () => [FEED, OTHER] },
    replies: {
      async claude({ systemPrompt, prompt }) {
        const { items = [] } = prompt.startsWith('{') ? JSON.parse(prompt) : {};
        if (/^(Review which items|You label)/.test(systemPrompt)) return { text: '{"items":[]}' };
        sent.push(...items.map(({ title }) => title));
        return { text: JSON.stringify({ items: items.map(({ n, text }) => ({ n, importance: 50, summary: text, why: 'A concrete new development.' })) }) };
      },
    },
  });
  // Older than the sorting window, so left to catch-up. Both feeds carry the same three articles.
  const old = (n) => ({ ...entry(n), publishedAt: entry(0).publishedAt - 20 * DAY - n * 60_000 });
  await env.store.recordFetch(FEED.url, [901, 902, 903].map(old), ok);
  await env.store.recordFetch(OTHER.url, [901, 902, 903].map((n) => ({ ...old(n), guid: `b${n}` })), ok);
  const running = await env.start();
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'unlimited' } });
  await running.add(...Array.from({ length: 25 }, (_, i) => i + 1));
  await running.add(...Array.from({ length: 150 }, (_, i) => i + 26));
  const job = () => running.status({ name: 'person' }).sortingJobs.feed;
  for (let i = 0; i < 1500 && job().state !== 'done'; i += 1) await settle(10);
  await running.drain();
  assert.deepEqual([job().state, job().sorted, job().pending], ['done', 175, 0]);
  assert.equal(new Set(sent).size, sent.length, 'no item was paid for twice');
  assert.equal(sent.length, 178, 'the new items and one of each old story');

  assert.equal((await running.call('POST /api/ai/sort-now', { scope: 'read' })).job.state, 'done');
  await running.drain();
  assert.equal(sent.length, 178, 'Sort now with nothing waiting sends nothing');
  await assert.rejects(running.call('POST /api/ai/sort-now', {}), /Choose Feed or Mail/);
});

test('between rounds the server says when the next one is, and Sort now starts it early', { timeout: 60_000 }, async (t) => {
  let requests = 0;
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    // No tick of its own during the test.
    options: { tickMs: 600_000 },
    replies: { claude: async ({ prompt }) => { requests += 1; return { text: JSON.stringify({ items: JSON.parse(prompt).items.map(({ n }) => ({ n, importance: 50 })) }) }; } },
  });
  const running = await env.start();
  await running.add(1, 2, 3);
  const job = () => running.status({ name: 'person' }).sortingJobs.feed;
  assert.deepEqual([job().state, job().nextAt], ['queued', env.clock.at + 600_000]);
  assert.equal(requests, 0);
  assert.equal((await running.call('POST /api/ai/sort-now', { scope: 'read' })).job.state, 'queued');
  for (let i = 0; i < 500 && job().state !== 'done'; i += 1) await settle(10);
  assert.deepEqual([job().state, requests > 0], ['done', true]);
});
