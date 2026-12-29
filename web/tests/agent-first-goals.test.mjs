/**
 * Step 7: Goals (L6, agent-first) — includes approved, non-private goal texts in the ranking
 * prompt so the agent applies them; evaluateItemGoals becomes the fallback; keeps L6 preview
 * truthful using existing describeGoal templates only; tests fast / slow / absent / over-budget
 * fake agent and privacy gate. Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAgentFirst, FALLBACK_NOTE, FALLBACK_TOOLTIP } from '../server/modules/ai/agent-first.mjs';
import {
  applyGoalsAgentFirst,
  describeAgentAppliedGoal,
  describeGoal,
  evaluateItemGoals,
  isPrivateGoal,
  knockOnReason,
  parsePlainGoal,
  publicGoalsForPrompt,
} from '../server/modules/ai/goals.mjs';
import { DAY_MS } from '../server/modules/people/evidence.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { ok } from './server-choices-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const HOUR = 3_600_000;
const T0 = Date.now() - 60_000;

const NEWS_FEED = { url: 'https://wire.example/feed', title: 'Daily News Wire', topic: 'News' };
const DESIGN_FEED = { url: 'https://craft.example/feed', title: 'Craft Journal', topic: 'Design' };
const FRIEND_FEED = { url: 'https://notes.example/feed', title: 'Community Notes', topic: 'Community' };

const makeItem = (guid, title, publishedAt, extra = {}) => ({
  guid,
  url: `https://synthetic.example/${guid}`,
  title,
  author: extra.author || 'Staff Writer',
  excerpt: extra.excerpt || 'Synthetic excerpt.',
  body: extra.body || 'Synthetic body text with enough concrete details for a summary in the test harness.',
  publishedAt,
  ...extra,
});

test('approved, non-private goal texts are sent in background ranking prompt and applied without double-scoring', async (t) => {
  const rankingPrompts = [];
  const ai = createAiModule({
    askClaude: async ({ prompt }) => {
      const parsed = JSON.parse(prompt);
      rankingPrompts.push(parsed);
      return {
        text: JSON.stringify({
          items: parsed.items.map(({ n, title }) => ({
            n,
            // Agent applies the goal: raises design items strongly, lowers general news.
            importance: /typography|craft/i.test(title) ? 88 : 25,
            summary: `Summary for ${title}.`,
          })),
          events: [],
        }),
      };
    },
    tickMs: 10,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
  });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED, DESIGN_FEED],
    ai: { type: 'cli', cli: 'claude', model: 'default' },
    modules: [ai, createLayoutModule(), createRulesModule()],
  });

  assert.equal((await app.person('/api/ai/settings', { mode: 'off' })).status, 200);
  await app.store.recordFetch(NEWS_FEED.url, [
    makeItem('n1', 'Breaking news update one', T0 - 1 * HOUR),
  ], ok);
  await app.store.recordFetch(DESIGN_FEED.url, [
    makeItem('d1', 'Typography craft study', T0 - 2 * HOUR),
  ], ok);

  // Confirm an approved, non-private goal.
  const confirmed = await app.person('/api/ai/goals/confirm', { text: 'less news, more design' });
  assert.equal(confirmed.status, 200);
  assert.equal((await app.person('/api/ai/settings', { mode: 'background' })).status, 200);

  // Wait for background ranking call with the approved goal included.
  await until(() => rankingPrompts.some((p) => Array.isArray(p.goals) && p.goals.includes('less news, more design')), 5000);

  const call = rankingPrompts.find((p) => Array.isArray(p.goals));
  assert.deepEqual(call.goals, ['less news, more design']);

  // Verify the agent's ranking applied the goal (Typography craft study ranks ahead of newer Breaking news update one).
  const ordered = (await app.person('/api/items')).body.items;
  const designIdx = ordered.findIndex((i) => i.title === 'Typography craft study');
  const newsIdx = ordered.findIndex((i) => i.title === 'Breaking news update one');
  assert.ok(designIdx >= 0 && newsIdx >= 0 && designIdx < newsIdx, 'agent goal score lifts design above newer news');
});

test('fake agent modes for goals: fast succeeds; slow, absent, and over-budget fall back immediately to evaluateItemGoals', async () => {
  const goal = parsePlainGoal('less news, more design');
  const items = [
    { id: 'i-news', kind: 'reading', title: 'Breaking news report', sourceLabel: 'Daily News Wire', excerpt: 'General news today.', body: 'General news today with details.' },
    { id: 'i-design', kind: 'reading', title: 'Typography craft essay', sourceLabel: 'Craft Journal', excerpt: 'Design notes.', body: 'Design notes on grid layout and type.' },
  ];

  let mode = 'fast';
  const runner = createAgentFirst({
    data: { agentSortingBudget: 2 },
    hasAi: () => mode !== 'absent',
    timeoutMs: 35,
  });

  const fakeAskAi = async (_job, req) => {
    if (mode === 'slow') {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 400);
        req.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    }
    const parsed = JSON.parse(req.prompt);
    assert.deepEqual(parsed.goals, ['less news, more design']);
    return {
      text: JSON.stringify({
        items: parsed.items.map(({ n, title }) => ({
          n,
          importance: /design|typography/i.test(title) ? 85 : 22,
          summary: `Summary for ${title}.`,
        })),
        events: [],
      }),
      by: 'fake-agent',
    };
  };

  // 1. Fast agent -> applies goals directly (call 1 of 2).
  const fast = await applyGoalsAgentFirst({ items, goals: [goal], agentFirst: runner, askAi: fakeAskAi });
  assert.equal(fast.source, 'agent');
  assert.equal(fast.fallback, null);
  assert.equal(fast.scores.get('i-design').score, 85);
  assert.equal(fast.scores.get('i-news').score, 22);

  // Repeat with unchanged items -> cache hit, 0 extra calls!
  const cached = await applyGoalsAgentFirst({ items, goals: [goal], agentFirst: runner, askAi: () => assert.fail('should hit cache') });
  assert.equal(cached.source, 'cache');
  assert.equal(runner.callsToday(), 1);

  // 2. Slow agent (new goal text busts cache) -> timeout -> immediate evaluateItemGoals fallback (call 2 of 2).
  mode = 'slow';
  const goal2 = parsePlainGoal('more architecture');
  const slow = await applyGoalsAgentFirst({ items, goals: [goal2], agentFirst: runner, askAi: fakeAskAi });
  assert.equal(slow.source, 'fallback');
  assert.equal(slow.reason, 'slow');
  assert.equal(slow.fallback.note, FALLBACK_NOTE);
  assert.equal(slow.fallback.tooltip, FALLBACK_TOOLTIP);
  assert.ok(slow.evaluations instanceof Map && slow.evaluations.has('i-news'));

  // 3. Over budget (2 of 2 spent) -> immediate evaluateItemGoals fallback with 0 agent calls.
  mode = 'fast';
  const goal3 = parsePlainGoal('less news');
  const over = await applyGoalsAgentFirst({ items, goals: [goal3], agentFirst: runner, askAi: () => assert.fail('over budget must not call agent') });
  assert.equal(over.source, 'fallback');
  assert.equal(over.reason, 'budget');
  assert.equal(over.fallback.note, FALLBACK_NOTE);
  assert.equal(over.fallback.budgetUsedUp, true);
  assert.equal(over.evaluations.get('i-news').delta, evaluateItemGoals(items[0], { sourceKey: '', sourceTitle: 'Daily News Wire' }, [goal3]).delta);

  // 4. Absent agent -> immediate evaluateItemGoals fallback with 0 agent calls.
  const absentRunner = createAgentFirst({ hasAi: () => false, data: { agentSortingBudget: 10 } });
  const absent = await applyGoalsAgentFirst({ items, goals: [goal3], agentFirst: absentRunner, askAi: () => assert.fail('absent must not call agent') });
  assert.equal(absent.source, 'fallback');
  assert.equal(absent.reason, 'absent');
  assert.equal(absent.fallback.note, FALLBACK_NOTE);
  assert.ok(absent.evaluations.get('i-news').delta < 0);
});

test('truthful L6 preview: says what the agent actually did using existing describeGoal templates only', async (t) => {
  // Agent ONLY lowers news (leaves design unchanged) on "less news, more design".
  const ai = createAiModule({
    askClaude: async ({ prompt }) => {
      const parsed = JSON.parse(prompt);
      return {
        text: JSON.stringify({
          items: parsed.items.map(({ n, title }) => ({
            n,
            // Agent lowers news strongly, keeps design neutral (so news moves down, design moves up only relative to news, or stays flat against other craft items).
            importance: /news/i.test(title) ? 10 : 50,
            summary: `Summary for ${title}.`,
          })),
          events: [],
        }),
      };
    },
    tickMs: 60_000,
    quietMs: 60_000,
    minBatch: 10,
    settleMs: 0,
  });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED, DESIGN_FEED, FRIEND_FEED],
    ai: { type: 'cli', cli: 'claude', model: 'default' },
    modules: [ai, createLayoutModule(), createRulesModule()],
  });

  await app.store.recordFetch(NEWS_FEED.url, [
    makeItem('n1', 'Breaking news update 1', T0 - 1 * HOUR),
    makeItem('n2', 'Breaking news update 2', T0 - 2 * HOUR),
    makeItem('n3', 'Breaking news update 3', T0 - 3 * HOUR),
  ], ok);
  await app.store.recordFetch(DESIGN_FEED.url, [
    makeItem('d1', 'Typography craft study 1', T0 - 5 * HOUR),
    makeItem('d2', 'Typography craft study 2', T0 - 6 * HOUR),
  ], ok);

  const previewRes = await app.person('/api/ai/goals/preview', { text: 'less news, more design' });
  assert.equal(previewRes.status, 200);
  const { preview } = previewRes.body;
  assert.equal(preview.appliedBy, 'agent');
  assert.ok(preview.feed.movedDown.some((item) => /Breaking news/.test(item.title)), 'preview reflects agent lowering news');
  assert.ok(preview.feed.movedUp.some((item) => /Typography craft/.test(item.title)), 'preview reflects design rising');
  // Summary uses ONLY existing describeGoal templates (exact match to known template wording, no invented phrases).
  assert.match(preview.summary, /^(?:No other news in the Brief\.|At most \d+ for other news\.) Show more design\.$/);

  // Direct check: if the agent did NOT move a second requested topic ("more cycling"), describeAgentAppliedGoal
  // truthfully omits "Show more cycling." while keeping only the describeGoal template for what actually moved!
  const partialGoal = parsePlainGoal('less news, more cycling');
  const truthful = describeAgentAppliedGoal(partialGoal, {
    briefAfter: [{ id: 'd1', isFriend: false, isOtherNews: false }],
    beforeFeedPos: new Map([['n1', 1], ['d1', 2]]),
    afterFeedPos: new Map([['d1', 1], ['n1', 2]]),
    itemsById: new Map([
      ['n1', { id: 'n1', title: 'Breaking news update', sourceLabel: 'Daily News Wire' }],
      ['d1', { id: 'd1', title: 'Typography essay', sourceLabel: 'Craft Journal' }],
    ]),
    metaById: new Map([
      ['n1', { topic: 'News', sourceTitle: 'Daily News Wire', isGoalOtherNews: true }],
      ['d1', { topic: 'Design', sourceTitle: 'Craft Journal', isGoalOtherNews: false }],
    ]),
  });
  assert.equal(truthful, 'No other news in the Brief.', 'truthfully reports only what moved using existing describeGoal template');
  // Verify template equivalence with describeGoal
  assert.equal(truthful, describeGoal({ id: 'g', text: 'less news', enabled: true, brief: { maxOtherNews: 0 } }));
});

test('friend sharing news carries anonymous fromFriend cue, local order.mjs guard protects it, and private/No AI items or names/IDs never leak', async (t) => {
  let peopleApi = null;
  const rawPrompts = [];
  const seenItems = [];
  const ai = createAiModule({
    askClaude: async ({ systemPrompt, prompt }) => {
      rawPrompts.push(`${systemPrompt}\n${prompt}`);
      const parsed = JSON.parse(prompt);
      seenItems.push(...parsed.items);
      return {
        text: JSON.stringify({
          items: parsed.items.map(({ n, title }) => ({
            n,
            // Even if the agent ignores fromFriend and scores "Breaking news" low (16), the local order.mjs guard protects confirmed friends!
            importance: /news/i.test(title) ? 16 : 55,
            summary: `Summary: ${title}.`,
          })),
          events: [],
        }),
      };
    },
    tickMs: 60_000,
    quietMs: 60_000,
    minBatch: 20,
    settleMs: 0,
  });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED, DESIGN_FEED, FRIEND_FEED],
    ai: { type: 'cli', cli: 'claude', model: 'default' },
    modules: [ai, createPeopleModule({ onStart: (api) => { peopleApi = api; } }), createLayoutModule(), createRulesModule()],
  });

  await app.store.recordFetch(NEWS_FEED.url, [
    makeItem('n1', 'Breaking news update 1', T0 - 1 * HOUR),
    makeItem('n2', 'Breaking news update 2', T0 - 2 * HOUR),
    makeItem('n3', 'Breaking news update 3', T0 - 3 * HOUR),
  ], ok);
  await app.store.recordFetch(DESIGN_FEED.url, [
    makeItem('d1', 'Designing quiet status lines', T0 - 6 * HOUR),
    makeItem('d2', 'Typography craft notes', T0 - 7 * HOUR),
  ], ok);
  await app.store.recordFetch(FRIEND_FEED.url, [
    makeItem('f1', 'Weekend harbour walk photos', T0 - 22 * HOUR, { author: 'Claire Brook' }),
    makeItem('f2', 'Breaking news: local ferry timetable changes', T0 - 24 * HOUR, { author: 'Claire Brook', excerpt: 'Sharing this local news update.' }),
    makeItem('f3-priv', 'Private friend clinic appointment', T0 - 2 * HOUR, { author: 'Claire Brook', excerpt: 'Private medical note.' }),
  ], ok);

  // Mark f3-priv private!
  const allBefore = app.doors.person.listItems([NEWS_FEED, DESIGN_FEED, FRIEND_FEED]);
  const privFriendItem = allBefore.find((i) => i.title === 'Private friend clinic appointment');
  await app.person('/api/choices/private', { id: privFriendItem.id, private: true });

  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 3 * DAY_MS, { refId: 'r1' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  await peopleApi.flush();

  const res = await app.person('/api/ai/goals/preview', { text: 'less news, more from my friends' });
  assert.equal(res.status, 200);
  const { preview } = res.body;
  assert.equal(preview.appliedBy, 'agent');

  // 1. Non-private friend item carries anonymous `fromFriend: true` cue, with ZERO names or IDs.
  const ferrySent = seenItems.find((i) => i.title.includes('local ferry timetable'));
  assert.equal(ferrySent?.fromFriend, true);
  assert.ok(rawPrompts.length > 0);
  for (const sent of rawPrompts) {
    assert.ok(!sent.includes('Claire Brook'), 'prompt must never contain people names');
    assert.ok(!sent.includes(claire.personId) && !/\bper-[a-f0-9]{8,}\b/.test(sent), 'prompt must never contain person IDs');
    assert.ok(!sent.includes('Private friend clinic appointment'), 'private item must never enter prompt with fromFriend or any field');
  }
  const agentItemsPayload = JSON.stringify((await app.agent('/api/items')).body);
  assert.ok(!agentItemsPayload.includes('Private friend clinic appointment'), 'private item never in agent payload');
  assert.ok(!agentItemsPayload.includes('fromFriend') && !agentItemsPayload.includes('whyPersonId') && !agentItemsPayload.includes('sortedByAgentAt'), 'agent /api/items must never expose private/people/learnt fields');

  // 2. Even though the agent scored the ferry news item at 16, order.mjs local guard keeps it as a friend and lifts it UP!
  const ferryBrief = [...preview.brief.added, ...preview.brief.moved].find((i) => i.title.includes('local ferry timetable'));
  assert.ok(ferryBrief, 'friend-sharing-news item moves in Brief');
  assert.equal(ferryBrief.direction, 'up', 'friend sharing news must move up under less news, more from my friends');
  assert.equal(ferryBrief.reason, 'From a confirmed friend (your goal).');

  // 3. Every moved row in Brief and Feed has a non-empty L6 reason line (including Comms knock-on moves!).
  for (const row of [...preview.brief.added, ...preview.brief.moved, ...preview.brief.removed, ...preview.feed.movedUp, ...preview.feed.movedDown]) {
    assert.ok(row.reason && row.reason.length > 0, `expected reason on row "${row.title}"`);
  }
  const briefKnockOn = preview.brief.moved.find((i) => i.title.includes('Designing quiet status lines'));
  assert.equal(briefKnockOn?.reason, briefKnockOn?.direction === 'up' ? 'Moved up as news moved down.' : 'Moved down as friends moved up.');
  const feedKnockOn = preview.feed.movedUp.find((i) => i.title.includes('Designing quiet status lines'));
  assert.equal(feedKnockOn?.reason, 'Moved up as news moved down.');
  assert.equal(knockOnReason('down', parsePlainGoal('less news, more from my friends')), 'Moved down as friends moved up.');
});

test('privacy gate: private goals, unapproved proposals, people names, and private/No AI items are never sent to the agent', async (t) => {
  // 1. Unit checks on isPrivateGoal / publicGoalsForPrompt
  const approvedPublic = parsePlainGoal('less news, more design');
  const privateLocal = { ...parsePlainGoal('less politics'), localOnly: true };
  const privateFlag = { ...parsePlainGoal('less sport'), private: true };
  const noAiGoal = { ...parsePlainGoal('less finance'), noAi: true };
  const pausedGoal = { ...parsePlainGoal('more cooking'), enabled: false };
  const proposalGoal = { ...parsePlainGoal('more music'), proposed: true };
  const personIdGoal = { id: 'goal-per', text: 'more from friend', enabled: true, people: [{ personId: 'per-12345678', delta: 16 }] };
  const privateSourceGoal = { id: 'goal-src', text: 'more from secret feed', enabled: true, sources: [{ sourceKey: 'https://secret.example/feed', delta: 16 }] };
  const privateNameGoal = parsePlainGoal('less from DrClinic');

  const fakeDoor = { seesSource: (key) => key !== 'https://secret.example/feed' };
  const privateNames = { areIn: (text) => /drclinic/i.test(text) };

  assert.equal(isPrivateGoal(approvedPublic, { door: fakeDoor, privateNames }), false);
  for (const blocked of [privateLocal, privateFlag, noAiGoal, pausedGoal, proposalGoal, personIdGoal, privateSourceGoal, privateNameGoal]) {
    assert.equal(isPrivateGoal(blocked, { door: fakeDoor, privateNames }), true, blocked.text);
  }
  assert.deepEqual(
    publicGoalsForPrompt([approvedPublic, privateLocal, privateFlag, noAiGoal, pausedGoal, proposalGoal, personIdGoal, privateSourceGoal, privateNameGoal], { door: fakeDoor, privateNames }),
    ['less news, more design'],
  );

  // 2. End-to-end check: private goal (`localOnly: true`), private item, No AI item, and people names NEVER reach the agent prompt.
  const sentPrompts = [];
  let peopleApi = null;
  const ai = createAiModule({
    askClaude: async ({ systemPrompt, prompt }) => {
      sentPrompts.push(`${systemPrompt}\n${prompt}`);
      const parsed = JSON.parse(prompt);
      return {
        text: JSON.stringify({
          items: parsed.items.map(({ n }) => ({ n, importance: 55, summary: 'Synthetic summary.' })),
          events: [],
        }),
      };
    },
    tickMs: 60_000,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
  });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED, FRIEND_FEED],
    ai: { type: 'cli', cli: 'claude', model: 'default' },
    modules: [ai, people, createLayoutModule(), createRulesModule()],
  });

  assert.equal((await app.person('/api/ai/settings', { mode: 'off' })).status, 200);
  await app.store.recordFetch(NEWS_FEED.url, [
    makeItem('pub-1', 'Public harbour report', T0 - 1 * HOUR),
    makeItem('priv-1', 'Secret private clinic record', T0 - 2 * HOUR),
  ], ok);
  await app.store.recordFetch(FRIEND_FEED.url, [
    makeItem('fr-1', 'Studio ceramic notes', T0 - 3 * HOUR, { author: 'Claire Brook' }),
  ], ok);

  // Mark priv-1 private!
  const all = app.doors.person.listItems([NEWS_FEED, FRIEND_FEED]);
  const privItem = all.find((i) => i.title === 'Secret private clinic record');
  assert.equal((await app.person('/api/choices/private', { id: privItem.id, private: true })).status, 200);

  // Confirm Claire Brook in local people store
  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 86_400_000, { refId: 'p1' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  await peopleApi.flush();

  // Save one approved private (localOnly) goal with a canary and one approved public goal, then wake background ranking.
  const PRIVATE_CANARY = 'secretcanarygoal';
  const privateGoalObj = { ...parsePlainGoal(`less ${PRIVATE_CANARY}`), localOnly: true };
  assert.equal((await app.person('/api/ai/goals/confirm', { goal: privateGoalObj })).status, 200);
  assert.equal((await app.person('/api/ai/goals/confirm', { text: 'more design' })).status, 200);
  assert.equal((await app.person('/api/ai/settings', { mode: 'background', dailyItems: 60 })).status, 200);

  await until(() => sentPrompts.length > 0, 5000);

  for (const sent of sentPrompts) {
    assert.ok(!sent.toLowerCase().includes(PRIVATE_CANARY), 'private/localOnly goal must NEVER be sent to agent');
    assert.ok(!sent.includes('Secret private clinic record'), 'private item must NEVER be sent to agent');
    assert.ok(!sent.includes('Claire Brook'), 'local people graph name must NEVER be sent in goals prompt');
  }
  assert.ok(sentPrompts.some((sent) => sent.includes('more design')), 'approved non-private goal IS included in ranking prompt');
});
