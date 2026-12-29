/** The list of the Feed: its edition, one event with its other reports, and Trending. Invented data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { arrange, countNew, importantArrivals, makeEdition, wantedFirst } from '../src/places/feed/edition.js';
import { HIDE_TOPIC_MS } from '../src/places/feed/state.js';
import { hasTrendingAi, pickTopics, updatedLine } from '../src/places/feed/trending.js';
import { renderFeedTop, renderTrending } from '../src/places/feed/views.js';
import { readingLength } from '../src/reader/length.js';
import { groupVisibleItems } from '../src/shared/lists.js';
import { createStore } from '../src/state/store.js';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const NOW = new Date(2026, 11, 14, 9).getTime();
const item = (id, extra = {}) => ({ id, kind: 'reading', status: 'active', pinned: false, title: id, gist: '', body: '', sourceLabel: 'Paper', publishedAt: NOW - 3600_000, ...extra });
const ids = (list) => list.map(({ id }) => id);

test('an edition keeps its order, and what comes later waits', () => {
  const edition = makeEdition([item('a'), item('b', { why: 'yes' }), item('c')], ({ why }) => Boolean(why), { key: 'one', at: NOW });
  const later = [item('new'), item('c'), item('a'), item('b')];
  assert.deepEqual(ids(arrange(later, edition)), ['b', 'a', 'c']);
  assert.equal(countNew(later, edition), 1);
  assert.equal(countNew([...later, item('mail', { kind: 'mail' }), item('old', { status: 'done' })], edition), 1);
  assert.deepEqual(ids(arrange([item('a'), item('c', { pinned: true })], edition)), ['c', 'a'], 'what the person pins goes first');
});

test('important arrivals require a strong rank and a distinct, eligible story', () => {
  const old = item('first report', { groupLead: 'late lead' });
  const edition = makeEdition([old], () => true, { key: 'one', at: NOW });
  const lifted = (id, extra) => item(id, { priority: 'lifted', sortOrder: 1, ...extra });
  const arrivals = [
    old, lifted('late lead'), lifted('private', { private: true }),
    lifted('local', { localLabel: { localOnly: true } }),
    lifted('hidden', { hiddenBy: 'r1' }), lifted('lowered', { lowered: true }),
    lifted('read', { read: true }), lifted('filed lower', { sectionChoice: 'more' }),
    item('generic pick', { forYouPick: true, why: 'Worth a look' }),
    lifted('arrival', { sortOrder: 2 }),
    lifted('follow-up', { groupLead: 'arrival', sortOrder: 3 }),
    item('explicitly high', { agentPriority: 'high', sortOrder: 0 }),
  ];
  assert.deepEqual(ids(importantArrivals(arrivals, edition, new Set())), ['explicitly high', 'arrival']);
  assert.deepEqual(ids(importantArrivals(arrivals, edition, new Set(['arrival']))), ['explicitly high']);
});

test('more and less count at once in an edition, but what is in hand keeps its place', () => {
  const edition = makeEdition(['a', 'b', 'c', 'd', 'e'].map((id) => item(id, { why: 'abc'.includes(id) })), ({ why }) => why, { key: 'one', at: NOW });
  const list = [item('a', { lowered: true }), item('b'), item('c'), item('d'), item('e', { ruledBy: 'r1' })];
  const shown = (inHand) => groupVisibleItems('feed', 'active', arrange(list, edition, inHand), null, { edition, inHand }).map(({ items }) => ids(items));
  assert.deepEqual(shown(null), [['b', 'c', 'e'], ['d', 'a']]);
  assert.deepEqual(shown('a'), [['a', 'b', 'c', 'e'], ['d']]);
  assert.deepEqual(shown('e'), [['b', 'c'], ['d', 'e', 'a']]);
});

test('what a rule hides is not new, and no topic', () => {
  const hiddenBy = { id: 'r', label: 'Never lamps' };
  const edition = makeEdition([item('a')], () => false, { key: 'one', at: NOW });
  assert.equal(countNew([item('a'), item('b', { hiddenBy })], edition), 0);
  const withOneHidden = pickTopics([LAMPS], lamps.map((one, n) => (n ? one : { ...one, hiddenBy })));
  assert.deepEqual(withOneHidden[0].ids, ['lamp-1', 'lamp-2'], 'hidden item excluded from topic');
  assert.deepEqual(pickTopics([LAMPS], lamps.map((one, n) => (n < 2 ? { ...one, hiddenBy } : one))), [], 'fewer than 2 visible items yields no topic');
});

test('one event takes one place, and a report never disappears with a lead that is not there', () => {
  const list = [item('lead', { alsoIn: [{ id: 'other' }] }), item('other', { groupLead: 'lead' }), item('alone', { groupLead: 'gone' })];
  assert.deepEqual(ids(arrange(list, null)), ['lead', 'alone']);
  const edition = makeEdition([item('other'), item('alone')], () => false, { key: 'one', at: NOW });
  assert.deepEqual(ids(arrange(list, edition)), ['other', 'alone'], 'the lead came later and waits, so the report stays');
});

const lamps = ['Alder', 'Birch', 'Cedar'].map((sourceLabel, n) => item(`lamp-${n}`, { sourceLabel }));
const LAMPS = { key: 'street lamp', label: 'Street lamps in Ghent', ids: ids(lamps) };

test('a topic shows what is in this edition, and only with enough of it', () => {
  assert.deepEqual(pickTopics([LAMPS], [...lamps, item('other')]), [{ ...LAMPS, sources: ['Alder', 'Birch', 'Cedar'] }]);
  assert.deepEqual(pickTopics([{ ...LAMPS, ids: [...LAMPS.ids, 'later'] }], lamps)[0].ids, LAMPS.ids, 'what came later waits');
  assert.equal(pickTopics([LAMPS], lamps.slice(1)).length, 1, 'two stories from two sources make a topic');
  assert.deepEqual(pickTopics([LAMPS], lamps.slice(2)), [], 'one story is not enough');
  assert.deepEqual(pickTopics([LAMPS], lamps.map((one) => ({ ...one, sourceLabel: 'Alder' }))), [], 'one source');
  assert.deepEqual(pickTopics([LAMPS], lamps.map((one, n) => (n < 2 ? { ...one, private: { by: 'item' } } : one))), [], 'private');
  assert.deepEqual(pickTopics([LAMPS], lamps, ['street lamp']), [], 'hidden by the person');
});

test('Find new is hidden when no AI is set up, and Updated line matches Mac wording', () => {
  const baseState = {
    section: 'feed',
    isServerMode: true,
    feed: { showsTrending: true, topic: null, trending: [{ ...LAMPS, sources: ['Alder', 'Birch', 'Cedar'] }], trendingExpanded: false, trendingBusy: null, trendingNotice: '', hiddenTopicCount: 0 },
  };
  const withoutAi = { ...baseState, server: { ai: { state: 'none' }, trending: { updatedAt: NOW - 12 * 60_000, hasAi: false } } };
  const withAi = { ...baseState, server: { ai: { state: 'ready' }, trending: { updatedAt: NOW - 12 * 60_000, hasAi: true } } };
  assert.equal(hasTrendingAi(withoutAi), false);
  assert.equal(hasTrendingAi(withAi), true);
  assert.doesNotMatch(renderTrending(withoutAi), /find-new-trending|Find new/);
  assert.match(renderTrending(withAi), /data-action="find-new-trending"[\s\S]*Find new/);
  assert.match(renderTrending(withAi), /data-action="hide-topic"/, 'per-card dismiss button');
  assert.match(renderTrending(withAi), /data-menu="trending"/, 'options menu for Hide trending');
  assert.equal(updatedLine(NOW - 20_000, NOW), 'Updated just now');
  assert.equal(updatedLine(NOW - 12 * 60_000, NOW), 'Updated 12 min ago');
  assert.equal(updatedLine(NOW - 3 * 3_600_000, NOW), 'Updated 3 h ago');
  assert.equal(updatedLine(NOW - 3 * 86_400_000, NOW), 'Updated 3 days ago');
});

test('Feed and Trending omit daily exhaustion while retaining other status messages', () => {
  const fallback = { active: true, budgetUsedUp: true, budgetLine: 'Daily limit detail', budgetCompact: 'Daily limit compact' };
  const state = {
    section: 'feed', place: { id: 'feed' }, statusFilter: 'active', query: '', isServerMode: true,
    feed: { showsTrending: true, trending: [{ ...LAMPS, sources: ['Alder', 'Birch', 'Cedar'] }], trendingNotice: 'The model could not be reached.' },
    server: { ai: { state: 'ready', fallback }, trending: { fallback } },
  };
  for (const aiFallback of [fallback, { active: false }]) {
    const html = renderFeedTop({ ...state, server: { ...state.server, ai: { fallback: aiFallback } } });
    assert.doesNotMatch(html, /Daily limit|Change limit|feed-fallback-meta|Sorted without your agent/);
    assert.match(html, /The model could not be reached\./);
    assert.match(html, /Street lamps in Ghent/);
  }
  state.server.ai.fallback = { active: true, reason: 'slow', budgetUsedUp: false };
  assert.match(renderFeedTop(state), /Sorted without your agent\./);
});

test('per-topic hide lasts 3 days and Trending hide/show toggles cleanly', async () => {
  const storage = memoryStorage();
  const store = createStore(createDemoAdapter(), { themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null });
  await store.init();
  const before = Date.now();
  store.hideTopic('street lamp');
  const saved = JSON.parse(storage.getItem('counterphase.web.view.v1'));
  assert.ok(saved.hiddenTopics['street lamp'] >= before + HIDE_TOPIC_MS - 1000 && saved.hiddenTopics['street lamp'] <= Date.now() + HIDE_TOPIC_MS + 1000, 'hidden for 3 days');
  assert.equal(store.getState().feed.showsTrending, true);
  store.setTrending(false, { isTold: true });
  assert.equal(store.getState().feed.showsTrending, false);
  store.setTrending(true);
  assert.equal(store.getState().feed.showsTrending, true);
});

test('the length of an article is only given when it is known', () => {
  assert.equal(readingLength(item('a', { body: 'word '.repeat(40) })), '');
  assert.equal(readingLength(item('a', { body: 'word '.repeat(1150) })), '5 min');
  assert.equal(readingLength(item('a', { body: 'word', readMinutes: 7 })), '7 min');
});

test('what the person asked for goes before general news, and only a few of it', () => {
  const list = ['death', 'storm', 'i1', 'x', 'i2', 'i3', 'i4', 'i5'].map((id) => ({ id }));
  const order = (items, isWanted) => wantedFirst(items, isWanted).map(({ id }) => id);
  assert.deepEqual(order(list, ({ id }) => id[0] === 'i'), ['i1', 'i2', 'i3', 'i4', 'death', 'storm', 'x', 'i5']);
  assert.deepEqual(wantedFirst(list, () => false), list);
  // With a Brief, the Feed opens as that does.
  const withPage = list.map((item) => (item.id === 'x' ? { ...item, pagePlace: 0 } : item.id === 'i2' ? { ...item, pagePlace: 1 } : item));
  assert.deepEqual(order(withPage, ({ id }) => id[0] === 'i').slice(0, 4), ['x', 'i2', 'death', 'storm']);
});
