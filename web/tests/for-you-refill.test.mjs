/**
 * "For you" refill & invite tests (synthetic data only):
 * - picks used up -> a refill happens within the daily agent budget, batched and cached;
 * - budget spent or AI off -> rule-based fallback runs;
 * - nothing to pick -> quiet invite shows with Ask button (never falls silently to "Recent");
 * - private and No AI items never go to the agent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FALLBACK_NOTE,
  FOR_YOU_INVITE_BUTTON,
  FOR_YOU_INVITE_LINE,
  FOR_YOU_INVITE_PROMPT,
  FOR_YOU_REFILLING_LINE,
} from '../src/shared/agentFirst.js';
import { renderMain } from '../src/frame/list.js';
import { applyAskDraft } from '../src/places/ask/page.js';
import { feedActions } from '../src/places/feed/actions.js';
import { promoteInEdition } from '../src/places/feed/edition.js';
import { groupVisibleItems } from '../src/shared/lists.js';
import { createStore } from '../src/state/store.js';
import { FOR_YOU_SYSTEM_PROMPT, fallbackPickForYou, parseForYouAnswer } from '../server/modules/ai/for-you-refill.mjs';
import { JOBS } from '../server/modules/ai/jobs.mjs';
import { CLAUDE, FEED, setUp, T0 } from './server-ai-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const makeFeedItem = (id, extra = {}) => ({
  id,
  kind: 'reading',
  status: 'active',
  pinned: false,
  read: false,
  title: `Story ${id}`,
  gist: `Gist for ${id}`,
  body: `Body text for ${id}.`,
  sourceLabel: 'Alder Weekly',
  author: 'Alder Weekly',
  avatarInitials: 'AW',
  avatarTone: 'world',
  timestampLabel: '09:00',
  publishedAt: T0 - 60_000,
  sortOrder: 0,
  priority: 'normal',
  saved: false,
  hasPicture: false,
  ...extra,
});

function makeServerSnapshot(items, extra = {}) {
  return {
    items,
    greeting: 'Good morning',
    briefDateLabel: 'Tuesday 15 December',
    atAGlance: '',
    refreshing: false,
    ask: { enabled: true },
    ai: { state: 'ready', mode: 'background', label: 'Claude', agentSortingBudget: 24, agentSortingUsed: 0 },
    sources: { favourites: [] },
    rules: [],
    layout: { versions: [] },
    trending: { topics: [] },
    ...extra,
  };
}

function makeFakeServerAdapter(snapshot, onFeature) {
  let listener = null;
  return {
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false, canImportSnapshot: false, capabilities: { writable: true } }),
    async load() {
      return snapshot;
    },
    async sync() {
      return snapshot;
    },
    async saveItems() {},
    async reset() {
      return snapshot;
    },
    subscribe(fn) {
      listener = fn;
      return () => { listener = null; };
    },
    emit(nextSnapshot) {
      listener?.(nextSnapshot);
    },
    async callFeature(path, body) {
      return onFeature(path, body);
    },
  };
}

test('picks used up -> agent refills within daily budget, batches & caches, and decorates items', async (t) => {
  const seenPrompts = [];
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      claude(request) {
        if (request.systemPrompt === FOR_YOU_SYSTEM_PROMPT) {
          const parsed = JSON.parse(request.prompt);
          seenPrompts.push(parsed);
          const picks = parsed.items.slice(0, 3).map(({ n, title }) => ({
            n,
            why: `Worth reading: ${title}.`,
          }));
          return { text: JSON.stringify({ picks }) };
        }
        return { text: JSON.stringify({ items: JSON.parse(request.prompt).items.map(({ n }) => ({ n, importance: 50, summary: `Summary ${n}.` })) }) };
      },
    },
    options: { tickMs: 60_000, quietMs: 60_000 },
  });

  const ai = await env.start();
  await ai.add(1, 2, 3, 4, 5, 6);

  // Mark items 1 and 2 as already read (earlier For you picks used up).
  const all = env.store.listItems([FEED]);
  const readIds = all.slice(0, 2).map(({ id }) => id);
  await env.store.applyChanges({ changes: readIds.map((id) => ({ id, read: true })) });

  // Refill via route within daily budget.
  const first = await ai.call('POST /api/ai/for-you/refill', { excludeIds: readIds, count: 3 });
  assert.equal(first.ok, true);
  assert.equal(first.source, 'agent');
  assert.equal(first.picks.length, 3);
  assert.equal(seenPrompts.length, 1, 'batched into one agent call');
  assert.equal(first.budget.used, 1);
  assert.equal(first.budget.limit, 24);
  for (const id of readIds) {
    assert.ok(!first.picks.some((p) => p.id === id), 'already-read picks are not re-picked');
  }

  // Decorated items on person door get forYouPick and why; agent door strips them.
  const personDecorated = ai.decorate(env.store.listItems([FEED]), { name: 'person' });
  const pickedIds = new Set(first.picks.map(({ id }) => id));
  const decoratedPicks = personDecorated.filter(({ id }) => pickedIds.has(id));
  assert.equal(decoratedPicks.length, 3);
  for (const item of decoratedPicks) {
    assert.equal(item.forYouPick, true);
    assert.match(item.why, /^Worth reading:/);
  }
  const agentDecorated = ai.decorate(env.store.listItems([FEED]), { name: 'agent' });
  for (const item of agentDecorated) {
    assert.equal(item.forYouPick, undefined);
  }

  // Add a fresh unread item and call refill again -> picks the new item within budget.
  // Test 6: the Brief holds only what the Feed has on top, so an unread item still waiting below the top is also
  // eligible now; what was read or already picked never is.
  const before = new Set(env.store.listItems([FEED]).map(({ id }) => id));
  await ai.add(7);
  const arrived = env.store.listItems([FEED]).find(({ id }) => !before.has(id));
  const nextRes = await ai.forYouRefill.refill({ excludeIds: [...readIds, ...pickedIds], count: 3 });
  assert.equal(nextRes.source, 'agent');
  assert.ok(nextRes.picks.some(({ id }) => id === arrived.id), 'newly arrived unread item picked in second batch');
  assert.ok(nextRes.picks.every(({ id }) => !readIds.includes(id) && !pickedIds.has(id)), 'nothing read or already picked');
  assert.equal(seenPrompts.length, 2);

  // Repeat when no unread items remain -> empty pool spends 0 agent calls.
  const third = await ai.call('POST /api/ai/for-you/refill', { excludeIds: [...readIds, ...pickedIds, ...nextRes.picks.map((p) => p.id)], count: 3 });
  assert.equal(third.source, 'empty');
  assert.equal(third.picks.length, 0);
  assert.equal(seenPrompts.length, 2, 'empty pool spends no agent call');
});

test('cache hit reuses previous agent result for unchanged pool without spending budget', async (t) => {
  let forYouCalls = 0;
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      claude(request) {
        if (request.systemPrompt === FOR_YOU_SYSTEM_PROMPT) {
          forYouCalls += 1;
          return { text: JSON.stringify({ picks: [] }) };
        }
        return { text: JSON.stringify({ items: [] }) };
      },
    },
    options: { tickMs: 60_000, quietMs: 60_000 },
  });

  const ai = await env.start();
  await ai.add(1, 2, 3);

  // First call: misses cache, calls agent once.
  const r1 = await ai.forYouRefill.refill({ count: 2 });
  assert.equal(r1.source, 'agent');
  assert.equal(forYouCalls, 1);
  assert.equal(ai.agentFirst.callsToday(), 1);

  // Second call on identical unchanged pool: hits content-hash cache with 0 extra calls.
  const r2 = await ai.forYouRefill.refill({ count: 2 });
  assert.equal(r2.source, 'cache');
  assert.equal(forYouCalls, 1, 'unchanged pool must hit cache');
  assert.equal(ai.agentFirst.callsToday(), 1, 'cache hit must not spend daily budget');
});

test('budget spent or AI off -> rule-based fallback runs with 0 agent calls', async (t) => {
  let agentCalls = 0;
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      claude(request) {
        if (request.systemPrompt === FOR_YOU_SYSTEM_PROMPT) agentCalls += 1;
        return { text: JSON.stringify({ picks: [] }) };
      },
    },
    options: { tickMs: 60_000, quietMs: 60_000 },
  });

  const ai = await env.start();
  await ai.add(1, 2, 3, 4, 5);

  // Spend the entire daily budget: a budget of 1, and one real request, counted by the daily allowance.
  await ai.call('POST /api/ai/settings', { agentSortingBudget: 1 });
  await ai.call('POST /api/ai/for-you/refill', { count: 3 });
  assert.equal(agentCalls, 1);
  assert.equal(ai.agentFirst.remaining(), 0);
  agentCalls = 0;
  await ai.add(6, 7); // new candidates, so the answer above is not reused

  const overBudget = await ai.call('POST /api/ai/for-you/refill', { count: 3 });
  assert.equal(overBudget.ok, true);
  assert.equal(overBudget.source, 'fallback');
  assert.equal(overBudget.reason, 'budget');
  assert.equal(overBudget.picks.length, 3);
  assert.equal(overBudget.fallback.budgetUsedUp, true);
  assert.equal(overBudget.fallback.note, FALLBACK_NOTE);
  assert.equal(agentCalls, 0, 'must not call agent when daily budget is spent');

  // Switch AI off -> fallback runs with 0 agent calls.
  await ai.call('POST /api/ai/settings', { agentSortingBudget: 24, mode: 'off' });
  const offRes = await ai.call('POST /api/ai/for-you/refill', { count: 2 });
  assert.equal(offRes.ok, true);
  assert.equal(offRes.source, 'fallback');
  assert.equal(offRes.reason, 'absent');
  assert.equal(offRes.picks.length, 2);
  assert.equal(agentCalls, 0, 'must not call agent when AI is off');

  // Unit check: fallback enforces per-source diversity (max 2 per source first).
  const diverse = fallbackPickForYou([
    { id: 'a1', source: 'Alpha', item: {} },
    { id: 'a2', source: 'Alpha', item: {} },
    { id: 'a3', source: 'Alpha', item: {} },
    { id: 'b1', source: 'Beta', item: {} },
  ], 3);
  assert.deepEqual(diverse.map(({ id }) => id), ['a1', 'a2', 'b1']);
});

test('private and No AI items never go to the agent', async (t) => {
  const sentPrompts = [];
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      claude(request) {
        if (request.systemPrompt === FOR_YOU_SYSTEM_PROMPT) {
          sentPrompts.push(request.prompt);
          const parsed = JSON.parse(request.prompt);
          return { text: JSON.stringify({ picks: parsed.items.map(({ n }) => ({ n, why: 'Public pick.' })) }) };
        }
        return { text: JSON.stringify({ items: [] }) };
      },
    },
    options: { tickMs: 60_000, quietMs: 60_000 },
  });

  const ai = await env.start();
  const NO_AI_FEED = { url: 'https://noai.example/feed', title: 'No AI Source' };
  await env.change({ feeds: [FEED, NO_AI_FEED] });
  await env.store.recordFetch(FEED.url, [
    { guid: 'pub-1', url: 'https://x.example/pub-1', title: 'Public harbour ferries update', author: '', excerpt: 'Public news.', body: 'Public ferries report.', publishedAt: T0 - 10_000 },
    { guid: 'priv-1', url: 'https://x.example/priv-1', title: 'Secret private medical diary', author: '', excerpt: 'Private text.', body: 'Strictly private details.', publishedAt: T0 - 20_000 },
  ], { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null });
  await env.store.recordFetch(NO_AI_FEED.url, [
    { guid: 'noai-1', url: 'https://noai.example/1', title: 'No-AI confidential memo', author: '', excerpt: 'No AI text.', body: 'Never send to AI.', publishedAt: T0 - 30_000 },
  ], { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null });

  const all = env.store.listItems([FEED, NO_AI_FEED]);
  const privItem = all.find((i) => i.title.includes('Secret private'));
  const noAiItem = all.find((i) => i.title.includes('No-AI confidential'));
  assert.ok(privItem && noAiItem);

  // Mark one item private via store privacy, and set the No-AI source to ai: 'none'.
  await env.store.choose([
    ['mark', privItem.id, { at: T0, by: 'person' }],
    ['account', NO_AI_FEED.url, { ai: 'none' }],
  ], { by: 'person' });

  const res = await ai.call('POST /api/ai/for-you/refill', { count: 6 });
  assert.equal(res.ok, true);
  assert.equal(res.source, 'agent');
  assert.equal(sentPrompts.length, 1);
  assert.match(sentPrompts[0], /Public harbour ferries update/);
  assert.doesNotMatch(sentPrompts[0], /Secret private medical diary/, 'private item must never go to agent');
  assert.doesNotMatch(sentPrompts[0], /No-AI confidential memo/, 'No AI source item must never go to agent');
  assert.equal(res.picks.length, 1);

  // Now only private & No AI items remain unread -> 0 additional agent calls, local fallback only.
  const second = await ai.call('POST /api/ai/for-you/refill', { count: 6 });
  assert.equal(second.source, 'fallback');
  assert.equal(second.reason, 'private');
  assert.equal(sentPrompts.length, 1, 'agent must never be called when only private / No AI items remain');
});

test('client store refills For you automatically when unread picks run out, and promotes into edition', async () => {
  const refillCalls = [];
  const items = [
    makeFeedItem('p1', { pagePlace: 0, read: true, title: 'Read Brief pick' }),
    makeFeedItem('u1', { title: 'Unread candidate 1', sourceLabel: 'Birch Press' }),
    makeFeedItem('u2', { title: 'Unread candidate 2', sourceLabel: 'Cedar Notes' }),
    makeFeedItem('u3', { title: 'Unread candidate 3', sourceLabel: 'Dune Weekly' }),
  ];
  const adapter = makeFakeServerAdapter(makeServerSnapshot(items), async (path, body) => {
    if (path === '/api/ai/for-you/refill') {
      refillCalls.push(body);
      return {
        ok: true,
        source: 'agent',
        picks: [
          { id: 'u1', why: 'Matches your reading.' },
          { id: 'u2', why: 'Strong overview of the topic.' },
        ],
      };
    }
    return { ok: true };
  });

  const storage = memoryStorage();
  const store = createStore(adapter, {
    themeStorage: storage,
    interestStorage: storage,
    customizationStorage: storage,
    proposalSessionStorage: null,
  });
  await store.init();
  // Wait a microtask for async refillForYou to settle.
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(refillCalls.length, 1, 'client automatically requested For you refill');
  const st = store.getState();
  assert.ok(st.feed.edition.first.includes('u1'), 'u1 promoted into edition.first');
  assert.ok(st.feed.edition.first.includes('u2'), 'u2 promoted into edition.first');
  assert.ok(!st.feed.edition.rest.includes('u1'), 'u1 removed from edition.rest');
  assert.equal(st.items.find((i) => i.id === 'u1').forYouPick, true);
  assert.equal(st.items.find((i) => i.id === 'u1').why, 'Matches your reading.');
  assert.equal(st.feed.forYouEmpty, false);

  // Direct unit check on promoteInEdition stability
  const promoted = promoteInEdition({ key: 'k', at: T0, first: ['p1'], rest: ['u1', 'u2', 'u3'] }, ['u2']);
  assert.deepEqual(promoted.first, ['p1', 'u2']);
  assert.deepEqual(promoted.rest, ['u1', 'u3']);
});

test('nothing to pick -> quiet invite shows with Ask button, never falls silently to Recent', () => {
  const restItems = [
    makeFeedItem('r1', { read: true, title: 'Already read story 1', sourceLabel: 'Alder Weekly' }),
    makeFeedItem('r2', { read: true, title: 'Already read story 2', sourceLabel: 'Birch Press' }),
  ];

  // 1. Feed with remaining read items and 0 For you picks -> For you invite + More (never Recent).
  const groups = groupVisibleItems('feed', 'active', restItems, new Map(), {
    edition: { key: 'day:1', at: T0, first: [], rest: ['r1', 'r2'] },
    favourites: [],
    moreGrouping: 'source',
    openMoreGroups: [],
    forYouEmpty: true,
  });
  assert.deepEqual(groups.map((g) => g.id), ['matters', 'more']);
  assert.equal(groups[0].title, 'For you');
  assert.equal(groups[0].isForYouInvite, true);
  assert.ok(!groups.some((g) => g.title === 'Recent'), 'Feed must never fall silently to Recent');

  // 2. Rendered HTML contains quiet invite line + Tell your agent button, and NO "Recent" heading.
  const state = {
    section: 'feed',
    place: { id: 'feed', label: 'Feed', tone: 'world', sections: ['reading', 'video', 'podcast', 'social'], parts: [] },
    statusFilter: 'active',
    query: '',
    items: restItems,
    visibleItems: restItems,
    selectedId: null,
    selectedItem: null,
    isServerMode: true,
    isLiveMode: false,
    isReadOnly: false,
    server: { ask: { enabled: true }, ai: { state: 'ready' }, trending: { topics: [] } },
    felt: {},
    podcast: { playingId: null, currentId: null, queue: [] },
    counts: {},
    interestMatchesById: new Map(),
    view: { density: { feed: 'balanced' }, folded: [], whole: [], batches: {}, hasFilter: false },
    flow: { phoneLook: 'list', desktopLook: 'list', isPhone: false, isChosen: false },
    feed: {
      edition: { key: 'day:1', at: T0, first: [], rest: ['r1', 'r2'] },
      newCount: 0,
      showsTrending: false,
      trending: [],
      trendingExpanded: false,
      trendingBusy: null,
      trendingNotice: '',
      hiddenTopicCount: 0,
      topic: null,
      inHand: null,
      favourites: [],
      moreGrouping: 'source',
      expandedRuns: [],
      openMoreGroups: [],
      manageFavouritesOpen: false,
      refillBusy: false,
      forYouEmpty: true,
    },
  };

  const html = renderMain(state);
  assert.match(html, new RegExp(FOR_YOU_INVITE_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(html, /data-action="for-you-tell-agent"/);
  assert.match(html, new RegExp(FOR_YOU_INVITE_BUTTON));
  assert.doesNotMatch(html, /<span class="group-title">Recent<\/span>/);

  // 3. Even with 0 active items in Feed (all done), the quiet invite still shows (not Recent).
  const emptyHtml = renderMain({ ...state, items: [], visibleItems: [] });
  assert.match(emptyHtml, /editorial-prompt/);
  assert.match(emptyHtml, /data-action="for-you-tell-agent"/);

  // 4. Clicking Tell your agent opens Ask with the draft prompt (not auto-sent).
  const opened = [];
  feedActions['for-you-tell-agent']({
    store: { openAsk: (id, opts) => opened.push({ id, opts }) },
  });
  assert.deepEqual(opened, [{ id: undefined, opts: { isNew: true, draft: FOR_YOU_INVITE_PROMPT } }]);

  // 5. parseForYouAnswer handles empty picks array and malformed input cleanly.
  assert.deepEqual(parseForYouAnswer('{"picks":[]}', [{ id: 'a' }]), []);
  assert.equal(parseForYouAnswer('not json', [{ id: 'a' }]), null);
});

test('Tell your agent opens Ask pre-filled with cursor at end, never sends automatically, and uses Comms final copy', async () => {
  // Verify Comms final strings verbatim.
  assert.equal(FOR_YOU_INVITE_LINE, 'No recommendations yet. Tell your agent what you’d like to see.');
  assert.equal(FOR_YOU_INVITE_BUTTON, 'Tell your agent');
  assert.equal(FOR_YOU_INVITE_PROMPT, 'Here’s what I’d like to see more of in my Feed: ');
  assert.equal(FOR_YOU_REFILLING_LINE, 'Finding more…');
  assert.equal(
    JOBS.forYou.about,
    'Unread public feed items, with your topics, goals and reading habits, to pick more for you when earlier picks are read or done.',
  );

  const featureCalls = [];
  const adapter = makeFakeServerAdapter(makeServerSnapshot([]), async (path, body) => {
    featureCalls.push({ path, body });
    return { ok: true, picks: [] };
  });
  const storage = memoryStorage();
  const store = createStore(adapter, {
    themeStorage: storage,
    interestStorage: storage,
    customizationStorage: storage,
    proposalSessionStorage: null,
  });
  await store.init();

  // Trigger the Tell your agent action.
  feedActions['for-you-tell-agent']({ store });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const st = store.getState();
  assert.equal(st.panel.isOpen, true, 'Ask panel opens');
  assert.equal(st.panel.tab, 'ask', 'Ask tab is active');
  assert.equal(st.ask.draft, 'Here’s what I’d like to see more of in my Feed: ');
  assert.equal(st.ask.draftSeq, 1);
  assert.equal(st.ask.isSending, false, 'must NOT send automatically');
  assert.equal(
    featureCalls.filter(({ path }) => path.startsWith('/api/ask/')).length,
    0,
    'no /api/ask/* request is sent automatically',
  );

  // Applying the draft to the textarea puts the cursor at the very end.
  let focused = false;
  let selection = null;
  const fakeBox = {
    value: '',
    focus() { focused = true; },
    setSelectionRange(start, end) { selection = [start, end]; },
  };
  assert.equal(applyAskDraft(fakeBox, st.ask.draft), true);
  assert.equal(fakeBox.value, 'Here’s what I’d like to see more of in my Feed: ');
  assert.equal(focused, true);
  assert.deepEqual(selection, [st.ask.draft.length, st.ask.draft.length]);
});

test('For you refill stays within the frozen edition, and showNewInFeed refills the renewed edition', async () => {
  const refillCalls = [];
  const initial = [
    makeFeedItem('p1', { pagePlace: 0, read: true, title: 'Read Brief pick' }),
  ];
  let currentSnapshot = makeServerSnapshot(initial, { layout: null });
  const adapter = {
    ...makeFakeServerAdapter(currentSnapshot, async (path, body) => {
      if (path === '/api/ai/for-you/refill') {
        refillCalls.push(body);
        throw new Error('404 unavailable');
      }
      return { ok: true };
    }),
    async sync() {
      return currentSnapshot;
    },
  };

  const storage = memoryStorage();
  const store = createStore(adapter, {
    themeStorage: storage,
    interestStorage: storage,
    customizationStorage: storage,
    proposalSessionStorage: null,
  });
  await store.init();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(refillCalls.length, 0, 'no unread items in edition, so no refill call');

  // A new unread item arrives while the edition is frozen: it must wait behind newCount, never leak into For you.
  currentSnapshot = makeServerSnapshot([
    makeFeedItem('fresh', { title: 'Fresh arrival', sourceLabel: 'Birch Press' }),
    ...initial,
  ], { layout: null });
  await store.syncServer();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(refillCalls.length, 0, 'waiting item outside the frozen edition must not trigger refill');
  assert.equal(store.getState().feed.newCount, 1);
  assert.ok(!store.getState().feed.edition.first.includes('fresh'), 'fresh item stays out of frozen edition');

  // Clicking "1 new item" renews the edition and refills For you with the new item.
  store.showNewInFeed();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(store.getState().feed.newCount, 0);
  assert.equal(refillCalls.length, 1, 'showNewInFeed triggers refill for the renewed edition');
  assert.ok(store.getState().feed.edition.first.includes('fresh'), 'fresh item promoted into renewed edition');
});
