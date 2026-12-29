/**
 * Step 10: The Brief's choice (agent-first) — one curation call over top permitted candidates
 * plus goals and public signals returns `top` and `more` IDs. Diversity caps stay as guard rails
 * on the agent's choice. `choosePage` is the immediate fallback when the agent is slow, absent,
 * over budget, or unusable. Private/No AI items and names/IDs never enter the curation prompt.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { contentHash, createAgentFirst, FALLBACK_NOTE } from '../server/modules/ai/agent-first.mjs';
import {
  applyDiversityGuardrails,
  BRIEF_CHOICE_PROMPT,
  BRIEF_CHOICE_SCHEMA,
  buildBriefChoiceKey,
  buildBriefChoicePrompt,
  choosePage,
  choosePageAgentFirst,
  readBriefChoice,
} from '../server/modules/ai/front-page.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { article, HOME, ok } from './server-choices-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const HOUR = 3_600_000;
const NOON = new Date(2026, 11, 15, 12).getTime();

const entry = (id, extra = {}) => ({
  id,
  title: `Story ${id}`,
  kind: 'reading',
  source: `source-${id}`,
  topic: 'General',
  rank: 50,
  publishedAt: NOON - HOUR,
  sources: 1,
  isActive: true,
  isOpen: true,
  ...extra,
});

test('BRIEF_CHOICE_PROMPT builds numbered candidates without raw IDs and applies diversity guardrails to agent picks', () => {
  assert.match(BRIEF_CHOICE_PROMPT, /"top"/);
  assert.deepEqual(BRIEF_CHOICE_SCHEMA.required, ['top', 'more']);

  // 10 items from one busy source + 12 items from 6 distinct sources
  const candidates = [
    ...Array.from({ length: 10 }, (_, i) => entry(`busy-${i}`, { source: 'busy-wire', topic: 'Wire', rank: 60 - i })),
    ...Array.from({ length: 12 }, (_, i) => entry(`div-${i}`, { source: `pub-${i % 6}`, topic: `Topic${i % 4}`, rank: 50 - i })),
  ];

  const prompt = JSON.parse(buildBriefChoicePrompt(candidates, {
    interests: ['Design'],
    less: ['Gossip'],
    goals: ['less news, more design'],
    habits: { often: ['Craft Journal'] },
    limits: { top: 5, total: 15 },
    now: NOON,
  }));
  assert.equal(prompt.items.length, 22);
  assert.doesNotMatch(JSON.stringify(prompt), /"id":/, 'model sees numbers, never raw IDs');
  assert.deepEqual(prompt.goals, ['less news, more design']);
  assert.deepEqual(prompt.habits, { often: ['Craft Journal'] });

  // Agent tries to fill the whole top & page with busy-wire (1..10): diversity guardrails MUST cap busy-wire!
  const rawChoice = readBriefChoice(JSON.stringify({
    top: [1, 2, 3, 4, 5],
    more: [6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  }), candidates);
  assert.deepEqual(rawChoice.top, ['busy-0', 'busy-1', 'busy-2', 'busy-3', 'busy-4']);

  const guarded = applyDiversityGuardrails(rawChoice, candidates, NOON);
  const allIds = [...guarded.top, ...guarded.more];
  assert.equal(allIds.length, 15);
  assert.equal(new Set(allIds).size, 15, 'no duplicates');
  assert.ok(allIds.filter((id) => id.startsWith('busy-')).length <= guarded.maxPerSource, 'maxPerSource guardrail holds');
  // Top has at most 1 busy-wire item (single-source cap in top)
  assert.equal(guarded.top.filter((id) => id.startsWith('busy-')).length, 1, 'top keeps at most 1 per source');
});

test('choosePageAgentFirst: fast agent curates in 1 call and caches; slow, absent, over-budget fall back to choosePage; privacy gate enforced', async () => {
  const candidates = [
    ...Array.from({ length: 12 }, (_, i) => entry(`pub-${i}`, { source: `src-${i}`, topic: `T${i % 4}`, rank: 60 - i })),
    entry('priv-1', { source: 'secret-src', title: 'SECRET-PRIVATE-ITEM', private: true, rank: 99 }),
    entry('noai-1', { source: 'closed-src', title: 'NO-AI-ITEM', noAi: true, rank: 98 }),
  ];

  // 1. Fast agent + privacy gate + cache hit
  const calls = [];
  const fastRunner = createAgentFirst({ now: () => NOON, data: { agentSortingBudget: 4 }, timeoutMs: 200 });
  const door = { getItem: (id) => (id === 'priv-1' || id === 'noai-1' ? null : { id }) };
  const askFast = async (job, req) => {
    calls.push({ job, req });
    const parsed = JSON.parse(req.prompt);
    // Agent chooses reverse order for top 3: items 12, 11, 10!
    return {
      text: JSON.stringify({
        top: [12, 11, 10],
        more: [9, 8, 7, 6, 5, 4, 3, 2, 1],
      }),
    };
  };

  const first = await choosePageAgentFirst(candidates, NOON, {
    askAi: askFast,
    agentFirst: fastRunner,
    door,
    goals: ['more woodworking'],
    habits: { often: ['Timber Notes'] },
  });
  assert.equal(first.source, 'agent');
  assert.equal(first.byAgent, true);
  assert.deepEqual(first.top, ['pub-11', 'pub-10', 'pub-9'], 'agent choice wins directly over rank fallback');
  assert.equal(calls.length, 1);
  assert.equal(fastRunner.callsToday(), 1);
  assert.doesNotMatch(JSON.stringify(calls), /SECRET-PRIVATE-ITEM|NO-AI-ITEM|priv-1|noai-1/, 'private and No AI items never sent');

  // Repeat with identical pool -> 0 new calls (cached)
  const second = await choosePageAgentFirst(candidates, NOON, {
    askAi: askFast,
    agentFirst: fastRunner,
    door,
    goals: ['more woodworking'],
    habits: { often: ['Timber Notes'] },
  });
  assert.equal(second.source, 'cache');
  assert.deepEqual(second.top, first.top);
  assert.equal(calls.length, 1, 'cached curation costs 0 calls');

  const fallbackBaseline = choosePage(candidates, NOON);

  // 2. Slow agent -> timeout fallback immediately to choosePage with FALLBACK_NOTE
  const slowRunner = createAgentFirst({ now: () => NOON, data: { agentSortingBudget: 4 }, timeoutMs: 35 });
  const slowRes = await choosePageAgentFirst(candidates, NOON, {
    askAi: async (_job, { signal }) => new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve({ text: '{"top":[1],"more":[]}' }), 500);
      signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); }, { once: true });
    }),
    agentFirst: slowRunner,
    door,
  });
  assert.equal(slowRes.source, 'fallback');
  assert.equal(slowRes.byAgent, false);
  assert.equal(slowRes.fallback.note, FALLBACK_NOTE);
  assert.equal(slowRes.fallback.reason, 'slow');
  assert.deepEqual(slowRes.top, fallbackBaseline.top);

  // 3. Absent agent -> fallback immediately with 0 calls
  const absentRunner = createAgentFirst({ now: () => NOON, data: { agentSortingBudget: 4 }, hasAi: () => false });
  const absentRes = await choosePageAgentFirst(candidates, NOON, {
    askAi: async () => { throw new Error('must not call'); },
    agentFirst: absentRunner,
    door,
  });
  assert.equal(absentRes.source, 'fallback');
  assert.equal(absentRes.fallback.reason, 'absent');
  assert.equal(absentRunner.callsToday(), 0);
  assert.deepEqual(absentRes.top, fallbackBaseline.top);

  // 4. Over budget -> fallback immediately with 0 calls
  const overData = { agentSortingBudget: 1, agentSorting: { day: new Date(NOON).toISOString().slice(0, 10), calls: 1, byJob: { brief: 1 }, byDay: {} } };
  const overRunner = createAgentFirst({ now: () => NOON, data: overData });
  const overRes = await choosePageAgentFirst(candidates, NOON, {
    askAi: async () => { throw new Error('must not call over budget'); },
    agentFirst: overRunner,
    door,
  });
  assert.equal(overRes.source, 'fallback');
  assert.equal(overRes.fallback.reason, 'budget');
  assert.deepEqual(overRes.top, fallbackBaseline.top);
});

test('POST /api/ai/front-page invokes agent-first Brief curation on renewal in 1 call', async (t) => {
  // This route runs on the real clock, so the articles are dated from now and not from NOON.
  const now = Date.now();
  const FEEDS = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((title) => ({ url: `https://${title.toLowerCase()}.example/feed`, title }));
  const curationPrompts = [];
  const ai = createAiModule({
    askClaude: async ({ systemPrompt, prompt }) => {
      const parsed = JSON.parse(prompt);
      if (systemPrompt.includes('curate the calm daily Brief front page')) {
        curationPrompts.push(parsed);
        // Pick the last 3 candidates as top, rest as more
        const nums = parsed.items.map(({ n }) => n);
        const rev = [...nums].reverse();
        return { text: JSON.stringify({ top: rev.slice(0, 3), more: rev.slice(3) }) };
      }
      return {
        text: JSON.stringify({
          // A rating alone does not reach the Feed's top, which the Brief picks from: the reason has to be readable.
          items: parsed.items.map(({ n, text }) => ({ n, importance: 55, why: 'Workshop news.', summary: text.split('. ')[0] + '.' })),
        }),
      };
    },
    tickMs: 15,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
  });

  const app = await openReaders(t, {
    feeds: FEEDS,
    accounts: [HOME],
    ai: { type: 'cli', cli: 'claude', model: 'default' },
    modules: [ai, createLayoutModule()],
  });
  for (let f = 0; f < FEEDS.length; f += 1) {
    await app.store.recordFetch(FEEDS[f].url, [
      article(f * 10 + 1, { title: `${FEEDS[f].title} Story 1`, body: 'Long synthetic text about workshops. '.repeat(10), publishedAt: now - (f + 1) * HOUR }),
      article(f * 10 + 2, { title: `${FEEDS[f].title} Story 2`, body: 'Long synthetic text about timber. '.repeat(10), publishedAt: now - (f + 6) * HOUR }),
    ], ok);
  }
  await app.person(SERVER_API.items);
  await until(async () => (await app.person('/api/ai/status')).body.status.waiting === 0 && (await app.person(SERVER_API.items)).body.items.every((i) => i.summaryBy), 'initial items scored');

  // Arrive one new item so renewal runs
  await app.store.recordFetch(FEEDS[4].url, [
    article(999, { title: 'Fresh Arrival', body: 'Fresh arrival text about harbour ferries. '.repeat(10), publishedAt: now }),
  ], ok);
  const beforePage = (await app.person('/api/ai/status')).body.status.frontPage;
  const renew = await app.person('/api/ai/front-page', { reason: 'new', from: beforePage.id });
  assert.equal(renew.status, 200);
  assert.equal(curationPrompts.length, 1, 'exactly 1 curation call on Brief renewal');
  await app.person(SERVER_API.items);
  const afterPage = (await app.person('/api/ai/status')).body.status.frontPage;
  assert.notEqual(afterPage.id, beforePage.id);
  assert.equal(afterPage.top.length, 3);
});

test('Brief choice key ignores ageHours: simulated day every 6 minutes spends 1 call instead of 200 (or 24 budget cap), persists across restart, and re-checks door', async () => {
  // Counterphase's day starts at 04:00 (day.mjs); simulate one full day (04:00 -> 23:54 UTC = 200 openings every 6 min).
  const DAY_START = Date.UTC(2026, 11, 15, 4, 0, 0);
  const SIX_MIN = 6 * 60_000;
  const OPENINGS_PER_DAY = 200; // 20 hours / 6 minutes within one calendar day
  const candidates = Array.from({ length: 12 }, (_, i) => entry(`story-${i}`, {
    source: `pub-${i}`,
    topic: `Topic${i % 4}`,
    rank: 60 - i,
    publishedAt: DAY_START - (i + 1) * HOUR,
  }));

  // 1. Measure "before" (old prompt-hash key that included ageHours rounded to 0.1h):
  const oldKeys = new Set();
  for (let step = 0; step < OPENINGS_PER_DAY; step += 1) {
    const at = DAY_START + step * SIX_MIN;
    const oldPrompt = buildBriefChoicePrompt(candidates, {
      interests: ['Design'],
      less: ['Gossip'],
      goals: ['more design'],
      habits: { often: ['pub-0'] },
      limits: { top: 5, total: 15 },
      now: at,
    });
    oldKeys.add(contentHash(oldPrompt));
  }
  const beforeCallsUncapped = oldKeys.size;
  const beforeCallsWith24Budget = Math.min(24, beforeCallsUncapped);
  assert.equal(beforeCallsUncapped, 200, 'old prompt hash changed on every 6-minute opening (200/day)');
  assert.equal(beforeCallsWith24Budget, 24, 'old key exhausted the 24-call budget within 2.4 hours');

  // 2. Measure "after" (fixed age-independent key across the exact same 240 openings):
  let clock = DAY_START;
  const persistedState = { agentSortingBudget: 24 };
  const runner = createAgentFirst({ now: () => clock, data: persistedState, timeoutMs: 200 });
  const openIds = new Set(candidates.map((c) => c.id));
  const door = { getItem: (id) => (openIds.has(id) ? { id } : null) };
  let agentCalls = 0;
  const askAi = async (_job, req) => {
    agentCalls += 1;
    const parsed = JSON.parse(req.prompt);
    const nums = parsed.items.map(({ n }) => n);
    return { text: JSON.stringify({ top: nums.slice(0, 3), more: nums.slice(3) }) };
  };

  let firstPick = null;
  for (let step = 0; step < OPENINGS_PER_DAY; step += 1) {
    clock = DAY_START + step * SIX_MIN;
    const res = await choosePageAgentFirst(candidates, clock, {
      askAi,
      agentFirst: runner,
      door,
      timeZone: 'UTC',
      interests: ['Design'],
      less: ['Gossip'],
      goals: ['more design'],
      habits: { often: ['pub-0'] },
    });
    if (step === 0) {
      assert.equal(res.source, 'agent');
      firstPick = res;
    } else {
      assert.equal(res.source, 'cache');
      assert.deepEqual(res.top, firstPick.top);
    }
  }
  assert.equal(agentCalls, 1, 'simulated 24h day of 6-minute Brief openings spends exactly 1 agent call');
  assert.equal(runner.callsToday(), 1);
  assert.ok(persistedState.briefChoice && persistedState.briefChoice.key, 'last Brief choice is persisted in AI state');

  // 3. Restart simulation: brand-new agentFirst instance with the persisted AI state -> 0 calls!
  const restartedRunner = createAgentFirst({
    now: () => clock,
    data: structuredClone(persistedState),
    timeoutMs: 200,
  });
  const afterRestart = await choosePageAgentFirst(candidates, clock, {
    askAi,
    agentFirst: restartedRunner,
    door,
    timeZone: 'UTC',
    interests: ['Design'],
    less: ['Gossip'],
    goals: ['more design'],
    habits: { often: ['pub-0'] },
  });
  assert.equal(afterRestart.source, 'cache', 'restart reuses persisted Brief choice');
  assert.equal(agentCalls, 1, 'restart with nothing new spends 0 calls');
  assert.deepEqual(afterRestart.top, firstPick.top);

  // 4. Privacy re-check on persisted choice: an item made private is dropped through the door!
  const privateId = firstPick.top[0];
  const staleState = structuredClone(persistedState);
  // Even if persisted state still mentions the now-private ID, door blocks it and pruneUnavailable strips it.
  openIds.delete(privateId);
  const privateRestartRunner = createAgentFirst({
    now: () => clock,
    data: staleState,
    door,
    timeoutMs: 200,
  });
  privateRestartRunner.pruneUnavailable(door);
  assert.ok(!staleState.briefChoice.top.includes(privateId), 'pruneUnavailable drops newly private item from persisted briefChoice');
  // And reusing a persisted choice whose key matches still drops any item blocked by the door:
  const guardedRes = await choosePageAgentFirst(candidates, clock, {
    askAi,
    agentFirst: privateRestartRunner,
    door,
    timeZone: 'UTC',
    interests: ['Design'],
    less: ['Gossip'],
    goals: ['more design'],
    habits: { often: ['pub-0'] },
  });
  assert.ok(!guardedRes.top.includes(privateId) && !guardedRes.more.includes(privateId), 'private item never returned');
  // Restore openIds for the remaining change tests
  openIds.add(privateId);

  // 5. New candidate item arrives (e.g. a new reading/mail digest item) -> exactly 1 call; nothing new -> 0 calls
  const callsBeforeNewItem = agentCalls;
  const withNewItem = [
    ...candidates,
    entry('new-arrival-1', { source: 'pub-new', title: 'Fresh Workshop Dispatch', publishedAt: clock }),
  ];
  openIds.add('new-arrival-1');
  const newItemRes = await choosePageAgentFirst(withNewItem, clock, {
    askAi,
    agentFirst: runner,
    door,
    timeZone: 'UTC',
    interests: ['Design'],
    less: ['Gossip'],
    goals: ['more design'],
    habits: { often: ['pub-0'] },
  });
  assert.equal(newItemRes.source, 'agent');
  assert.equal(agentCalls, callsBeforeNewItem + 1, 'new item triggers 1 call');

  // Repeat 12 minutes later with nothing new -> 0 calls
  clock += 2 * SIX_MIN;
  const repeatNewRes = await choosePageAgentFirst(withNewItem, clock, {
    askAi,
    agentFirst: runner,
    door,
    timeZone: 'UTC',
    interests: ['Design'],
    less: ['Gossip'],
    goals: ['more design'],
    habits: { often: ['pub-0'] },
  });
  assert.equal(repeatNewRes.source, 'cache');
  assert.equal(agentCalls, callsBeforeNewItem + 1, 'nothing new -> 0 calls');

  // 6. Real changes each trigger 1 call: interests, less, goals, and new calendar day
  const keyBase = buildBriefChoiceKey(withNewItem, { interests: ['Design'], less: ['Gossip'], goals: ['more design'], habits: { often: ['pub-0'] }, limits: { top: 5, total: 15 }, day: '2026-12-15' });
  assert.notEqual(
    buildBriefChoiceKey(withNewItem, { interests: ['Design', 'Architecture'], less: ['Gossip'], goals: ['more design'], habits: { often: ['pub-0'] }, limits: { top: 5, total: 15 }, day: '2026-12-15' }),
    keyBase,
    'interests change changes key',
  );
  assert.notEqual(
    buildBriefChoiceKey(withNewItem, { interests: ['Design'], less: ['Gossip', 'Sports'], goals: ['more design'], habits: { often: ['pub-0'] }, limits: { top: 5, total: 15 }, day: '2026-12-15' }),
    keyBase,
    '"less of this" changes key',
  );
  assert.notEqual(
    buildBriefChoiceKey(withNewItem, { interests: ['Design'], less: ['Gossip'], goals: ['more craft'], habits: { often: ['pub-0'] }, limits: { top: 5, total: 15 }, day: '2026-12-15' }),
    keyBase,
    'new goal changes key',
  );
  assert.notEqual(
    buildBriefChoiceKey(withNewItem, { interests: ['Design'], less: ['Gossip'], goals: ['more design'], habits: { often: ['pub-0'] }, limits: { top: 5, total: 15 }, day: '2026-12-16' }),
    keyBase,
    'new day changes key',
  );

  const callsBeforeGoal = agentCalls;
  await choosePageAgentFirst(withNewItem, clock, {
    askAi,
    agentFirst: runner,
    door,
    timeZone: 'UTC',
    interests: ['Design'],
    less: ['Gossip'],
    goals: ['more craft'],
    habits: { often: ['pub-0'] },
  });
  assert.equal(agentCalls, callsBeforeGoal + 1, 'goal change triggers 1 call');

  // Next day triggers 1 call
  clock = DAY_START + 24 * HOUR + SIX_MIN;
  await choosePageAgentFirst(withNewItem, clock, {
    askAi,
    agentFirst: runner,
    door,
    timeZone: 'UTC',
    interests: ['Design'],
    less: ['Gossip'],
    goals: ['more craft'],
    habits: { often: ['pub-0'] },
  });
  assert.equal(agentCalls, callsBeforeGoal + 2, 'new day triggers 1 call');
});
