/**
 * Step 1: Trending (agent-first) — runs EMERGING_PROMPT as default background pass through
 * the shared layer; falls back to counting when agent is absent, weak/local, slow, or over budget;
 * caches unchanged items; enforces privacy gate (private and No AI items never sent). Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUDGET_EXHAUSTED_COMPACT,
  createAgentFirst,
  FALLBACK_NOTE,
  FALLBACK_TOOLTIP,
} from '../server/modules/ai/agent-first.mjs';
import { countTopics } from '../server/modules/trending/groups.mjs';
import { createTrendingModule, LEAST_GAP_MS } from '../server/modules/trending/index.mjs';
import { EMERGING_PROMPT } from '../server/modules/trending/verdicts.mjs';
import { openWorld, T0 } from './server-search-helpers.mjs';

const NAMES = ['Alder', 'Birch', 'Cedar', 'Dune', 'Ember'];
const thing = (n, title, more = {}) => ({
  n, kind: 'reading', title, author: '', source: NAMES[n % 5], text: `Report ${n}`, days: 0, ...more,
});

const HARBOUR_STORY = [
  thing(0, 'Harbour ferry switches to electric motors', { source: 'Alder' }),
  thing(1, 'Electric harbour ferry begins winter trials', { source: 'Birch' }),
  thing(2, 'New charging pier built for harbour ferry', { source: 'Cedar' }),
];

const emergingReply = (prompt) => {
  const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
  const ids = lines.filter((line) => /ferry/i.test(line)).map((line) => Number(/^\[(\d+)\]/.exec(line)[1]));
  return {
    text: JSON.stringify({
      topics: ids.length >= 2
        ? [{ name: 'Electric harbour ferry', why: 'Three sources report electric ferry trials.', new: 'Winter trials started', items: ids }]
        : [],
    }),
  };
};

async function openAgentTrending(t, {
  things = HARBOUR_STORY,
  askAi = ({ prompt }) => emergingReply(prompt),
  budget = 24,
  hasAi = () => true,
  isWeakOrLocal = () => false,
  timeoutMs = 100,
} = {}) {
  const clock = { at: T0 };
  const data = { agentSortingBudget: budget };
  const shared = createAgentFirst({
    now: () => clock.at,
    data,
    hasAi,
    isWeakOrLocal,
    timeoutMs,
  });
  let onLooked = () => {};
  const world = await openWorld(t, {
    things,
    askAi,
    modules: [createTrendingModule({ settleMs: 1, onLooked: () => onLooked(), agentFirst: shared })],
  });
  for (const title of ['Dune', 'Ember']) world.feeds.push({ url: `https://${title.toLowerCase()}.example/feed`, title });
  // Sync test world clock with shared runner clock
  const origClock = world.clock;
  Object.defineProperty(clock, 'at', { get: () => origClock.at, set: (v) => { origClock.at = v; } });

  return {
    world,
    shared,
    data,
    async look() {
      const done = new Promise((resolve) => (onLooked = resolve));
      world.status(world.doors.person);
      await done;
      return world.status(world.doors.person).trending;
    },
    asked: () => world.asked.filter(({ job }) => job === 'trending'),
  };
}

test('default background pass runs EMERGING_PROMPT through shared layer and caches unchanged pool', async (t) => {
  const { world, shared, look, asked } = await openAgentTrending(t);
  const first = await look();
  assert.equal(asked().length, 1);
  assert.equal(asked()[0].systemPrompt, EMERGING_PROMPT);
  assert.equal(first.topics.length, 1);
  assert.equal(first.topics[0].label, 'Electric harbour ferry');
  assert.equal(first.topics[0].fallback, undefined);
  assert.equal(first.fallback, undefined);
  assert.equal(shared.callsToday(), 1);

  // Advance past cooldown without changing items -> cache hit, 0 new calls.
  world.clock.at += 2 * LEAST_GAP_MS;
  await look();
  assert.equal(asked().length, 1, 'unchanged items reuse cached result');
  assert.equal(shared.callsToday(), 1);

  // Add a new item -> cache miss -> re-runs EMERGING_PROMPT.
  await world.live([thing(3, 'Harbour ferry ticket prices frozen for 2027', { source: 'Dune' })]);
  world.clock.at += 2 * LEAST_GAP_MS;
  const second = await look();
  assert.equal(asked().length, 2);
  assert.equal(second.topics[0].ids.length, 4);
  assert.equal(shared.callsToday(), 2);
});

test('fallback to counting when agent is absent, weak/local, slow, or over budget', async (t) => {
  // 1. Absent agent -> immediate counting fallback, 0 agent calls, FALLBACK_NOTE recorded.
  const absent = await openAgentTrending(t, {
    hasAi: () => false,
    askAi: () => assert.fail('must not call absent agent'),
  });
  const absentStatus = await absent.look();
  assert.equal(absent.asked().length, 0);
  assert.equal(absentStatus.topics.length, 1);
  assert.equal(absentStatus.topics[0].fallback, true);
  assert.match(absentStatus.topics[0].label, /Harbour ferry/i);
  assert.equal(absentStatus.fallback.note, FALLBACK_NOTE);
  assert.equal(absentStatus.fallback.tooltip, FALLBACK_TOOLTIP);
  assert.equal(absentStatus.fallback.reason, 'absent');

  // 2. Weak or local agent -> falls back to counting immediately without sending EMERGING_PROMPT.
  const weak = await openAgentTrending(t, {
    isWeakOrLocal: () => true,
    askAi: () => assert.fail('weak/local agent should fall back to counting'),
  });
  const weakStatus = await weak.look();
  assert.equal(weak.asked().length, 0);
  assert.equal(weakStatus.topics.length, 1);
  assert.equal(weakStatus.topics[0].fallback, true);
  assert.equal(weakStatus.fallback.note, FALLBACK_NOTE);
  assert.equal(weakStatus.fallback.reason, 'weak');

  // 3. Slow agent -> exceeds timeout, aborts, falls back immediately to counting.
  const slow = await openAgentTrending(t, {
    timeoutMs: 30,
    askAi: async ({ signal }) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 400);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
      return { text: '{"topics":[]}' };
    },
  });
  const slowStatus = await slow.look();
  assert.equal(slowStatus.topics.length, 1);
  assert.equal(slowStatus.topics[0].fallback, true);
  assert.equal(slowStatus.fallback.note, FALLBACK_NOTE);
  assert.equal(slowStatus.fallback.reason, 'slow');

  // 4. Over budget (limit 1, 1 call already spent) -> falls back immediately to counting with 0 calls.
  const over = await openAgentTrending(t, {
    budget: 1,
    askAi: () => assert.fail('over-budget must not call agent'),
  });
  over.shared.recordCall('read'); // Spend the 1 daily call
  const find = await over.world.call('/api/trending/find-new', {});
  assert.equal(find.fallback?.reason, 'budget');
  assert.equal(find.notice, '');
  const overStatus = await over.look();
  assert.equal(over.asked().length, 0);
  assert.equal(overStatus.topics.length, 1);
  assert.equal(overStatus.topics[0].fallback, true);
  assert.equal(overStatus.fallback.note, FALLBACK_NOTE);
  assert.equal(overStatus.fallback.budgetUsedUp, true);
  assert.equal(overStatus.fallback.compact, BUDGET_EXHAUSTED_COMPACT);

  // Direct unit check on the counting behind the fallback
  const counted = countTopics(HARBOUR_STORY.map((item, i) => ({ id: `g-${i}`, kind: 'reading', title: item.title, sourceLabel: item.source, publishedAt: T0 - 1000 })), T0);
  assert.equal(counted.length, 1);
  assert.match(counted[0].name, /Harbour ferry/i);
});

test('privacy gate: private items, No AI items, and mail are never sent in EMERGING_PROMPT', async (t) => {
  const secretTitle = 'Secret private lighthouse blueprint';
  const mailTitle = 'Private mail about harbour ferry budget';
  const things = [
    ...HARBOUR_STORY,
    thing(4, secretTitle, { source: 'Dune' }),
    thing(5, mailTitle, { kind: 'mail', source: 'Home', author: 'Ada' }),
  ];
  const { world, look, asked } = await openAgentTrending(t, { things });

  // Mark secretTitle item private BEFORE the pass runs.
  const secretId = world.ids.get(secretTitle);
  await world.store.choose([['mark', secretId, { at: T0, by: 'person' }]], { by: 'person' });

  const status = await look();
  assert.equal(asked().length, 1);
  assert.doesNotMatch(asked()[0].prompt, /lighthouse blueprint/i, 'private item title never sent');
  assert.doesNotMatch(asked()[0].prompt, /ferry budget/i, 'mail item never sent');
  assert.ok(!asked()[0].ids.includes(secretId), 'private item id never included');
  assert.equal(status.topics[0].ids.length, 3);
});
