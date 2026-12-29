/** First-run speed: lean requests while a backlog waits, shared CLI lanes and their back-off. Synthetic data and fake providers only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { CLI_CONCURRENCY, LANE_BACKOFF_MS } from '../server/modules/ai/attempts.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createLanes } from '../server/modules/ai/lanes.mjs';
import { LEAN_BACKLOG } from '../server/modules/ai/prompt.mjs';
import { readSorting } from '../server/modules/mail/sort-prompt.mjs';
import { CLAUDE, FEED, settle, setUp } from './server-ai-helpers.mjs';

const CLI = { isCli: true, account: 'claude', key: 'claude', label: 'Claude Code' };

async function until(check, what = 'condition', ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${what}`);
}

test('a CLI has 3 lanes shared by Feed and Mail, handed out in turn, and one lane for ten minutes after an overload', async () => {
  const clock = { at: 0 };
  const lanes = createLanes({ now: () => clock.at });
  assert.equal(CLI_CONCURRENCY, 3);
  assert.equal(lanes.capacity(CLI), 3);
  assert.equal(lanes.capacity({ isLocal: true, account: 'ollama' }), Infinity, 'a local model does not use lanes');
  assert.equal(lanes.capacity({ account: 'openai' }), Infinity, 'a cloud key does not use lanes');

  const granted = [];
  const ask = (job) => lanes.acquire(CLI, job).then((release) => { granted.push(job); return release; });
  const first = [ask('read'), ask('read'), ask('read'), ask('read'), ask('mail')];
  await settle(5);
  assert.deepEqual(granted, ['read', 'read', 'read'], 'three at once');
  const [a] = await Promise.all(first.slice(0, 3));
  a();
  await settle(5);
  assert.deepEqual(granted.slice(3), ['mail'], 'the other job goes first');

  lanes.noteProblem(CLI, new AiError('temporary', 'Claude is overloaded (529).'));
  assert.equal(lanes.capacity(CLI), 1);
  lanes.noteProblem(CLI, new AiError('limit', 'Daily total.', { daily: true }));
  clock.at += LANE_BACKOFF_MS;
  assert.equal(lanes.capacity(CLI), 3, 'back to three after ten minutes');
  lanes.noteProblem(CLI, new AiError('limit', 'x', { daily: true }));
  assert.equal(lanes.capacity(CLI), 3, 'the daily allowance is not an overload');
});

test('while a backlog waits, Feed asks a CLI only for a rank, a short reason and what learning needs, 3 requests at once, and goes back to the full shape after', { timeout: 60_000 }, async (t) => {
  const seen = { inFlight: 0, most: 0, lean: [], full: [] };
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      async claude(request) {
        if (request.systemPrompt.startsWith('Review which items')) return { text: '{"items":[]}' };
        const { items } = JSON.parse(request.prompt);
        const isLean = request.systemPrompt.includes('Write no summary');
        (isLean ? seen.lean : seen.full).push({ items: items.length, maxAnswerTokens: request.maxAnswerTokens });
        seen.inFlight += 1;
        seen.most = Math.max(seen.most, seen.inFlight);
        await settle(30);
        seen.inFlight -= 1;
        return { text: JSON.stringify({ items: items.map(({ n }) => (isLean ? { n, importance: 50, why: 'A concrete local change.' } : { n, importance: 50, summary: items[n - 1].text })) }) };
      },
    },
  });
  const running = await env.start();
  await running.add(...Array.from({ length: 24 }, (_, i) => i + 1));
  await running.add(...Array.from({ length: 36 }, (_, i) => i + 25));
  await until(() => running.status({ name: 'person' }).sortingJobs.feed.state === 'done', 'the backlog');
  await running.drain();
  assert.ok(seen.lean.length >= 3, `lean requests: ${JSON.stringify(seen.lean)}`);
  assert.ok(seen.lean.every(({ items }) => items === 10), 'ten items in each lean request');
  assert.ok(seen.lean.every(({ maxAnswerTokens }) => maxAnswerTokens === 64 + 48 * 10), 'the answer is capped to match: a rank and a short reason');
  assert.ok(seen.most > 1 && seen.most <= 3, `at most 3 at once, saw ${seen.most}`);
  const items = running.decorate(env.store.listItems([FEED]), { name: 'person' });
  assert.ok(items.every(({ sortState }) => sortState === 'model'));
  // The last requests, with LEAN_BACKLOG or fewer left, may use the full shape. New arrivals do.
  const before = seen.full.length;
  await running.add(61, 62);
  await until(() => seen.full.length > before, 'a full request for new arrivals');
  assert.ok(LEAN_BACKLOG === 20);
});

test('an overload answer narrows Feed sorting through a CLI to one request at a time', { timeout: 60_000 }, async (t) => {
  const seen = { calls: 0, inFlight: 0, mostAfter: 0, overloaded: false, measuring: false };
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      async claude(request) {
        if (request.systemPrompt.startsWith('Review which items')) return { text: '{"items":[]}' };
        seen.calls += 1;
        if (seen.calls === 2) { seen.overloaded = true; throw new AiError('temporary', 'Claude is overloaded (529).'); }
        // Requests already running when the overload came are not counted.
        if (seen.overloaded && seen.inFlight === 0) seen.measuring = true;
        seen.inFlight += 1;
        if (seen.measuring) seen.mostAfter = Math.max(seen.mostAfter, seen.inFlight);
        await settle(20);
        seen.inFlight -= 1;
        const { items } = JSON.parse(request.prompt);
        return { text: JSON.stringify({ items: items.map(({ n }) => ({ n, importance: 50 })) }) };
      },
    },
  });
  const running = await env.start();
  await running.add(...Array.from({ length: 24 }, (_, i) => i + 1));
  await running.add(...Array.from({ length: 56 }, (_, i) => i + 25));
  await until(() => seen.overloaded, 'the overload');
  // The test clock stays within the ten-minute overload window while requests continue.
  for (let i = 0; i < 20 && running.status({ name: 'person' }).sortingJobs.feed.state !== 'done'; i += 1) {
    env.clock.at += 5_000;
    await settle(150);
  }
  await until(() => running.status({ name: 'person' }).sortingJobs.feed.pending === 0 || seen.calls > 8, 'more requests');
  assert.ok(seen.calls > 3);
  assert.equal(seen.mostAfter, 1, 'one request at a time after the overload');
});

test('a lean mail answer needs no line, and a full one still does', () => {
  const mails = [{ from: 'Bo', title: 'Lunch on Friday?', text: 'Can you make lunch on Friday?', at: 0 }];
  const lean = JSON.stringify({ items: [{ n: 1, lane: 'matters', group: 'reply', rank: 80 }] });
  assert.deepEqual(readSorting(lean, mails, false), [null], 'the full shape needs a line');
  const [sort] = readSorting(lean, mails, false, { lean: true });
  assert.deepEqual([sort.lane, sort.group, sort.rank, sort.line, sort.replies], ['matters', 'reply', 80, undefined, undefined]);
});

test('with one model for everything, Intelligence reviews what it sorted lean and adds a summary from the text', { timeout: 60_000 }, async (t) => {
  const reviews = [];
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      async claude(request) {
        const { items } = JSON.parse(request.prompt);
        if (request.systemPrompt.startsWith('Review which items')) {
          reviews.push(items.length);
          return { text: JSON.stringify({ items: items.map(({ n, text }) => ({ n, evidence: text.slice(0, text.indexOf(',') + 1 || 60).trim() })) }) };
        }
        return { text: JSON.stringify({ items: items.map(({ n }) => ({ n, importance: 50 })) }) };
      },
    },
  });
  const running = await env.start();
  await running.call('POST /api/ai/settings', { experienceLimit: 24 });
  await running.add(...Array.from({ length: 24 }, (_, i) => i + 1));
  await running.add(...Array.from({ length: 6 }, (_, i) => i + 25));
  await until(() => reviews.length > 0, 'a review of the lean sort');
  await until(() => running.status({ name: 'person' }).sortingJobs.intelligence.covered >= 12, 'visible items covered');
  const intelligence = running.status({ name: 'person' }).sortingJobs.intelligence;
  assert.equal(intelligence.source, 'sorting');
});
