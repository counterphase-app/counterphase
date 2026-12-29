/**
 * What the labelling pass costs, measured on synthetic Feed items (no real content). Not part of the suite:
 *   node --test tests/feed-labels-cost.mjs
 * Prints requests, estimated and approximate real input tokens, and answer tokens, for a first run of 720 items and a
 * day of 55 new ones. Token estimates count 3 bytes a token (pack.mjs); models count about 4, so "real" is 3/4 of it.
 */
import test from 'node:test';

import { estimateTokens } from '../server/modules/ai/pack.mjs';
import { CLAUDE, FEED, setUp } from './server-ai-helpers.mjs';

const WORDS = 'council harbour ferry timetable rumour leak phone update review battery chip launch release price market shares analysis opinion guide recipe festival match result league election budget school health climate rail strike museum exhibition podcast episode interview season trailer'.split(' ');
const sentence = (seed, n) => Array.from({ length: n }, (_, i) => WORDS[(seed * 7 + i * 13) % WORDS.length]).join(' ');
const body = (n) => Array.from({ length: 18 }, (_, i) => `${sentence(n + i, 14)}.`).join(' ').replace(/^./, (c) => c.toUpperCase());
const at0 = new Date(2026, 11, 20, 9).getTime();
const entry = (n) => ({ guid: `g${n}`, url: `https://x.example/${n}`, title: `${sentence(n, 7)} ${n}`, author: '', excerpt: '', body: body(n), publishedAt: at0 - n * 60_000 });
// A realistic answer: a topic now and then, two subjects, a kind of story.
const labelsFor = (n) => ({ n, subjects: [`${WORDS[n % WORDS.length]} line`, WORDS[(n + 3) % WORDS.length]], angle: ['announcement', 'review', 'analysis', 'event'][n % 4] });

async function measure(t, count) {
  const labelling = [];
  const sorting = [];
  const env = await setUp(t, {
    clock: { at: at0 },
    config: { ai: CLAUDE },
    replies: {
      async claude(request) {
        const input = JSON.parse(request.prompt);
        if (!input.items || request.systemPrompt.startsWith('Review which items')) return undefined;
        const size = estimateTokens(`${request.systemPrompt}\n${request.prompt}`);
        if (request.systemPrompt.startsWith('You label public articles')) {
          const text = JSON.stringify({ items: input.items.map(({ n }) => labelsFor(n)) });
          labelling.push({ items: input.items.length, input: size, answer: estimateTokens(text), bound: request.maxAnswerTokens });
          return { text };
        }
        sorting.push({ items: input.items.length, input: size });
        return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, importance: n % 5 === 0 ? 55 : 20 })) }) };
      },
    },
  });
  const running = await env.start();
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'unlimited' } });
  const job = () => running.status({ name: 'person' }).sortingJobs?.labels;
  // A fetch keeps at most 25 new items, so the backlog arrives in parts.
  for (let start = 0; start < count; start += 25) {
    await env.store.recordFetch(FEED.url, Array.from({ length: Math.min(25, count - start) }, (_, i) => entry(start + i + 1)), { lastAttemptAt: at0, lastSuccessAt: at0, nextAttemptAt: at0 + 1, failures: 0, error: null });
  }
  const deadline = Date.now() + 240_000;
  while (!(job()?.state === 'done' && job().total === count)) {
    if (Date.now() > deadline) throw new Error(`Not labelled: ${JSON.stringify(job())}, ${sorting.length} sorting and ${labelling.length} labelling requests`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const sum = (list, key) => list.reduce((total, one) => total + one[key], 0);
  return {
    items: count,
    sortingRequests: sorting.length,
    labelRequests: labelling.length,
    itemsPerLabelRequest: +(sum(labelling, 'items') / labelling.length).toFixed(1),
    labelInputEstimate: sum(labelling, 'input'),
    labelInputReal: Math.round(sum(labelling, 'input') * 0.75),
    labelAnswerReal: Math.round(sum(labelling, 'answer') * 0.75),
    labelAnswerBound: sum(labelling, 'bound'),
    sortingInputReal: Math.round(sum(sorting, 'input') * 0.75),
  };
}

test('first run of 720 Feed items', { timeout: 300_000 }, async (t) => {
  console.log('FIRST RUN', JSON.stringify(await measure(t, 720)));
});

test('a day of 55 new Feed items', { timeout: 300_000 }, async (t) => {
  console.log('ONE DAY', JSON.stringify(await measure(t, 55)));
});
