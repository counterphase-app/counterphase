/**
 * Feed F2: Favourites tier (3/5/10 cap, round-robin order, Manage), source-run folding &
 * busy-source throttling (1/2/4 by calmness), More collapsed groups (Source / Topic / Type),
 * Read/Watch/Listen filters, List/Cards/Flow looks, agent/table.js permissions, and server favourites.
 * Synthetic data only.
 */
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';

import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { FORMS, PRESS } from '../src/agent/table.js';
import { renderMain } from '../src/frame/list.js';
import { renderFeedCard } from '../src/places/feed/cards.js';
import { flowPages, renderFlow } from '../src/places/feed/flow/views.js';
import {
  favouriteReason,
  foldTierRuns,
  groupMoreItems,
  orderFavourites,
  sourceCapOf,
  tierCapOf,
} from '../src/places/feed/tiers.js';
import { renderManageFavourites } from '../src/places/feed/views.js';
import { groupVisibleItems } from '../src/shared/lists.js';
import { renderGroup } from '../src/shared/row.js';
import { createStore } from '../src/state/store.js';
import sourcesModule from '../server/modules/sources/index.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const NOW = new Date(2026, 11, 15, 9).getTime();

const item = (id, extra = {}) => ({
  id,
  kind: 'reading',
  status: 'active',
  pinned: false,
  read: false,
  title: `Title ${id}`,
  gist: `Gist for ${id}`,
  body: `Body text for ${id}.`,
  sourceLabel: 'Alder Weekly',
  author: 'Alder Weekly',
  avatarInitials: 'AW',
  avatarTone: 'world',
  timestampLabel: '09:00',
  publishedAt: NOW - 60_000,
  sortOrder: 0,
  priority: 'normal',
  saved: false,
  hasPicture: false,
  ...extra,
});

function makeState(items, overrides = {}) {
  const { feed: feedOverride, view: viewOverride, ...rest } = overrides;
  return {
    section: 'feed',
    place: { id: 'feed', label: 'Feed', tone: 'world', sections: ['reading', 'video', 'podcast', 'social'], parts: [
      { section: 'reading', label: 'Read' },
      { section: 'video', label: 'Watch' },
      { section: 'podcast', label: 'Listen' },
      { section: 'social', label: 'Social' },
    ] },
    statusFilter: 'active',
    query: '',
    items,
    visibleItems: items,
    selectedId: null,
    selectedItem: null,
    isServerMode: false,
    isLiveMode: false,
    isReadOnly: false,
    felt: {},
    podcast: { playingId: null, currentId: null, queue: [] },
    counts: {},
    interestMatchesById: new Map(),
    view: { density: { feed: 'balanced' }, folded: [], whole: [], batches: {}, hasFilter: false, ...viewOverride },
    flow: { phoneLook: 'list', desktopLook: 'list', isPhone: false, isChosen: false },
    feed: {
      edition: null,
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
      ...feedOverride,
    },
    ...rest,
  };
}

test('favourites tier orders round-robin across starred sources and caps at 3 / 5 / 10 by calmness', () => {
  const list = [
    item('a1', { sourceLabel: 'Alpha', publishedAt: NOW - 1000 }),
    item('a2', { sourceLabel: 'Alpha', publishedAt: NOW - 2000 }),
    item('a3', { sourceLabel: 'Alpha', publishedAt: NOW - 3000 }),
    item('b1', { sourceLabel: 'Beta', publishedAt: NOW - 4000 }),
    item('b2', { sourceLabel: 'Beta', publishedAt: NOW - 5000 }),
    item('c1', { sourceLabel: 'Cedar', publishedAt: NOW - 6000 }),
  ];
  assert.deepEqual(
    orderFavourites(list).map(({ id }) => id),
    ['a1', 'b1', 'c1', 'a2', 'b2', 'a3'],
    'each starred source surfaces its first post before a prolific source takes a second slot',
  );

  // Build 12 distinct starred sources so tier cap (3 / 5 / 10) is tested cleanly without source-cap interference.
  const twelve = Array.from({ length: 12 }, (_, n) => item(`s${n + 1}`, { sourceLabel: `Source ${n + 1}` }));
  const favNames = twelve.map(({ sourceLabel }) => sourceLabel);
  const groups = groupVisibleItems('feed', 'active', twelve, null, { favourites: favNames });
  assert.equal(groups[0].id, 'favourites');
  assert.equal(groups[0].title, 'Favourites');

  assert.equal(tierCapOf('calm'), 3);
  assert.equal(tierCapOf('balanced'), 5);
  assert.equal(tierCapOf('more'), 10);

  for (const [density, expectedShown, expectedHidden] of [['calm', 3, 9], ['balanced', 5, 7], ['more', 10, 2]]) {
    const res = foldTierRuns(groups[0].items, { sectionKey: 'favourites', density });
    assert.equal(res.entries.length, expectedShown, `${density} shows ${expectedShown}`);
    assert.equal(res.hidden, expectedHidden, `${density} hides ${expectedHidden}`);
  }
});

test('favourites match starred authors as well as sources, showing Favourite writer only when source is unstarred', () => {
  const byWriter = item('w1', { sourceLabel: 'General Gazette', author: 'Maya Lin' });
  const bySource = item('s1', { sourceLabel: 'Stratechery', author: 'Ben Thompson' });
  const lowered = item('l1', { sourceLabel: 'Stratechery', lowered: true });
  const groups = groupVisibleItems('feed', 'active', [byWriter, bySource, lowered], null, {
    favourites: ['Maya Lin', 'Stratechery'],
  });
  assert.equal(groups[0].id, 'favourites');
  assert.deepEqual(groups[0].items.map(({ id }) => id), ['w1', 's1'], 'lowered item is excluded from Favourites');
  assert.equal(favouriteReason(byWriter, ['Maya Lin']), 'Favourite writer');
  assert.equal(favouriteReason(bySource, ['Stratechery']), '');
});

test('source-run folding collapses extra items into "N more from {source}" with 1 / 2 / 4 throttling by calmness', () => {
  assert.equal(sourceCapOf('calm'), 1);
  assert.equal(sourceCapOf('balanced'), 2);
  assert.equal(sourceCapOf('more'), 4);

  const burst = Array.from({ length: 6 }, (_, n) => item(`v${n + 1}`, { sourceLabel: 'The Verge', why: 'Picked' }));
  const other = item('o1', { sourceLabel: 'Birch Notes', why: 'Picked' });
  const items = [...burst, other];

  // Calm: 1 per source -> 1 shown + run of 5 + other
  const calm = foldTierRuns(items, { sectionKey: 'forYou', density: 'calm' });
  assert.deepEqual(calm.entries.map((e) => (e.kind === 'item' ? e.item.id : `${e.items.length} more from ${e.source}`)), [
    'v1',
    '5 more from The Verge',
    'o1',
  ]);

  // Balanced: 2 per source -> 2 shown + run of 4 + other
  const balanced = foldTierRuns(items, { sectionKey: 'forYou', density: 'balanced' });
  assert.deepEqual(balanced.entries.map((e) => (e.kind === 'item' ? e.item.id : `${e.items.length} more from ${e.source}`)), [
    'v1',
    'v2',
    '4 more from The Verge',
    'o1',
  ]);

  // Show more: 4 per source -> 4 shown + run of 2 + other
  const more = foldTierRuns(items, { sectionKey: 'forYou', density: 'more' });
  assert.deepEqual(more.entries.map((e) => (e.kind === 'item' ? e.item.id : `${e.items.length} more from ${e.source}`)), [
    'v1',
    'v2',
    'v3',
    'v4',
    '2 more from The Verge',
    'o1',
  ]);

  // Expanding the run opens its items in place
  const expanded = foldTierRuns(items, {
    sectionKey: 'forYou',
    density: 'balanced',
    expandedRuns: ['run:forYou:the verge'],
  });
  const runEntry = expanded.entries.find((e) => e.kind === 'run');
  assert.equal(runEntry.open, true);
  assert.equal(runEntry.items.length, 4);

  // Selected item inside a folded run auto-opens that run
  const selectedInside = foldTierRuns(items, {
    sectionKey: 'forYou',
    density: 'calm',
    selectedId: 'v4',
  });
  assert.equal(selectedInside.entries.find((e) => e.kind === 'run').open, true);
});

test('More section groups by Source, Topic, and Type with unread count, newest headline, 3-thumb strip, and open-in-place', () => {
  const pool = [
    item('r1', { kind: 'reading', sourceLabel: 'Alder', title: 'Alder newest', publishedAt: NOW - 1000, read: false, hasPicture: true, topic: 'Design' }),
    item('r2', { kind: 'reading', sourceLabel: 'Alder', title: 'Alder older', publishedAt: NOW - 5000, read: true, hasPicture: true, topic: 'Design' }),
    item('r3', { kind: 'reading', sourceLabel: 'Alder', title: 'Alder oldest', publishedAt: NOW - 9000, read: false, hasPicture: true, topic: 'Design' }),
    item('r4', { kind: 'reading', sourceLabel: 'Alder', title: 'Alder fourth', publishedAt: NOW - 12000, read: false, hasPicture: true, topic: 'Design' }),
    item('v1', { kind: 'video', sourceLabel: 'Cinema Lab', title: 'Lens review', publishedAt: NOW - 2000, read: false, hasPicture: true, chips: [{ label: 'Hardware' }] }),
    item('p1', { kind: 'podcast', sourceLabel: 'Slow Radio', title: 'Episode 12', publishedAt: NOW - 3000, read: false, hasPicture: false }),
    item('s1', { kind: 'social', sourceLabel: 'Nora Hayes', title: 'Short note', publishedAt: NOW - 4000, read: true, hasPicture: false }),
  ];

  // By Source
  const bySource = groupMoreItems(pool, { grouping: 'source', openGroups: ['source:alder'] });
  assert.equal(bySource[0].label, 'Alder');
  assert.equal(bySource[0].newCount, 3);
  assert.equal(bySource[0].newest, 'Alder newest');
  assert.equal(bySource[0].thumbs.length, 3, 'strip caps at 3 thumbnails');
  assert.equal(bySource[0].open, true);
  assert.equal(bySource.find((g) => g.label === 'Cinema Lab').open, false);

  // By Topic (direct topic, chip fallback, Other last)
  const byTopic = groupMoreItems(pool, { grouping: 'topic' });
  assert.deepEqual(byTopic.map(({ label }) => label), ['Design', 'Hardware', 'Other']);
  assert.equal(byTopic.at(-1).key, 'topic:*other', 'Other is ordered last');

  // By Type (Read / Watch / Listen / Social)
  const byType = groupMoreItems(pool, { grouping: 'type' });
  assert.deepEqual(byType.map(({ label }) => label), ['Read', 'Watch', 'Listen', 'Social']);
  assert.equal(byType.find((g) => g.label === 'Listen').icon, 'podcast');
});

test('Read, Watch, Listen filters work with Favourites, For you, and More', () => {
  const mixed = [
    item('r-fav', { kind: 'reading', sourceLabel: 'Starred Blog' }),
    item('r-pick', { kind: 'reading', sourceLabel: 'Other Blog', why: 'Matches interest' }),
    item('r-more', { kind: 'reading', sourceLabel: 'Quiet Blog' }),
    item('v-fav', { kind: 'video', sourceLabel: 'Starred Channel' }),
    item('p-more', { kind: 'podcast', sourceLabel: 'Radio Show' }),
  ];
  const feed = { favourites: ['Starred Blog', 'Starred Channel'], moreGrouping: 'source', openMoreGroups: [] };

  const readGroups = groupVisibleItems('reading', 'active', mixed.filter((i) => i.kind === 'reading'), null, feed);
  assert.deepEqual(readGroups.map((g) => g.id), ['favourites', 'matters', 'more']);

  const watchGroups = groupVisibleItems('video', 'active', mixed.filter((i) => i.kind === 'video'), null, feed);
  assert.deepEqual(watchGroups.map((g) => g.id), ['favourites']);

  const listenGroups = groupVisibleItems('podcast', 'active', mixed.filter((i) => i.kind === 'podcast'), null, feed);
  assert.deepEqual(listenGroups.map((g) => g.id), ['active'], 'when no Favourites or For you exist in the filtered slice, Recent stays directly visible');

  const listenWithFav = groupVisibleItems(
    'podcast',
    'active',
    [...mixed.filter((i) => i.kind === 'podcast'), item('p-fav', { kind: 'podcast', sourceLabel: 'Starred Pod' })],
    null,
    { ...feed, favourites: [...feed.favourites, 'Starred Pod'] },
  );
  assert.deepEqual(listenWithFav.map((g) => g.id), ['favourites', 'more']);
});

test('List, Cards, and Flow looks render Favourites, folding, More, and Flow puts Favourites first without folding', () => {
  const items = [
    item('f1', { sourceLabel: 'Starred Press', title: 'Fav 1', hasPicture: true }),
    item('f2', { sourceLabel: 'Starred Press', title: 'Fav 2', hasPicture: true }),
    item('f3', { sourceLabel: 'Starred Press', title: 'Fav 3', hasPicture: true }),
    item('p1', { sourceLabel: 'Busy News', title: 'Pick 1', why: 'Important', hasPicture: true }),
    item('p2', { sourceLabel: 'Busy News', title: 'Pick 2', why: 'Important', hasPicture: true }),
    item('p3', { sourceLabel: 'Busy News', title: 'Pick 3', why: 'Important', hasPicture: true }),
    item('m1', { sourceLabel: 'Quiet Journal', title: 'More 1', hasPicture: true }),
    item('m2', { sourceLabel: 'Quiet Journal', title: 'More 2', hasPicture: true }),
  ];
  const base = makeState(items, {
    feed: { favourites: ['Starred Press'], moreGrouping: 'source', openMoreGroups: ['source:quiet journal'] },
  });

  // List look
  const listHtml = renderMain(base);
  assert.match(listHtml, /data-group="favourites"/);
  assert.match(listHtml, /data-action="manage-favourites"[\s\S]*Manage/);
  const shelves = listHtml.slice(listHtml.indexOf('class="groups editorial-rest"'));
  assert.match(shelves, /Favourites[\s\S]*group-count">1[\s\S]*id="item-f3"/);
  assert.doesNotMatch(shelves, /more from Starred Press/);
  assert.match(listHtml, /data-action="expand-run"[\s\S]*1 more from Busy News/);
  assert.match(listHtml, /data-menu="feedGrouping"[\s\S]*By source/);
  assert.match(listHtml, /data-action="toggle-more-group"/);
  assert.match(listHtml, /data-action="star-source"/);
  assert.match(listHtml, /more-group-items[\s\S]*More 1/, 'opened More group renders items in place');

  // Cards look
  const cardsState = makeState(items, {
    flow: { phoneLook: 'cards', desktopLook: 'cards', isPhone: false, isChosen: false },
    feed: { favourites: ['Starred Press'], moreGrouping: 'source', openMoreGroups: ['source:quiet journal'] },
  });
  const cardsHtml = renderMain(cardsState);
  assert.match(cardsHtml, /is-cards/);
  assert.match(cardsHtml, /feed-card[\s\S]*is-favourite/);
  assert.match(cardsHtml, /feed-run-row[\s\S]*1 more from Starred Press/);
  assert.match(cardsHtml, /more-group-items item-list[\s\S]*feed-card/);

  // Flow look: Favourites first, then For you, no folding applied
  const groups = groupVisibleItems('feed', 'active', items, null, base.feed);
  const pages = flowPages(groups);
  assert.deepEqual(pages.map(({ id }) => id), ['f1', 'f2', 'f3', 'p1', 'p2', 'p3'], 'Flow puts all Favourites first then For you with no folding');
  const flowHtml = renderFlow(base, groups);
  assert.match(flowHtml, /data-action="star-source"/);

  // Manage Favourites panel
  const manageHtml = renderManageFavourites({ ...base, feed: { ...base.feed, manageFavouritesOpen: true } });
  assert.match(manageHtml, /id="favourites-add-form"/);
  assert.match(manageHtml, /data-action="remove-favourite" data-id="Starred Press"/);
});

test('store toggles favourites, run folding, More grouping, and More groups cleanly', async () => {
  const storage = memoryStorage();
  const store = createStore(createDemoAdapter(), {
    themeStorage: storage,
    interestStorage: storage,
    customizationStorage: storage,
    proposalSessionStorage: null,
  });
  await store.init();
  await store.toggleFavourite('Alder Weekly');
  assert.deepEqual(store.getState().feed.favourites, ['Alder Weekly']);
  await store.toggleFavourite('alder weekly');
  assert.deepEqual(store.getState().feed.favourites, []);

  store.setMoreGrouping('topic');
  assert.equal(store.getState().feed.moreGrouping, 'topic');

  store.toggleFeedRun('run:forYou:alder');
  assert.deepEqual(store.getState().feed.expandedRuns, ['run:forYou:alder']);
  store.toggleFeedRun('run:forYou:alder');
  assert.deepEqual(store.getState().feed.expandedRuns, []);

  store.toggleMoreGroup('source:alder');
  assert.deepEqual(store.getState().feed.openMoreGroups, ['source:alder']);
  store.toggleMoreGroup('source:alder');
  assert.deepEqual(store.getState().feed.openMoreGroups, []);
});

test('agent/table.js marks star controls as person and expand/open groups as see', () => {
  assert.equal(PRESS['star-source'], 'person');
  assert.equal(PRESS['star-author'], 'person');
  assert.equal(PRESS['manage-favourites'], 'person');
  assert.equal(PRESS['remove-favourite'], 'person');
  assert.equal(FORMS['favourites-add-form'], 'person');
  assert.equal(PRESS['expand-run'], 'see');
  assert.equal(PRESS['toggle-more-group'], 'see');
});

test('server sources module persists favourites via person-only routes and exposes them in status', async () => {
  let saved = null;
  let notifications = 0;
  const ctx = {
    settings: {
      read: async () => saved,
      write: async (next) => { saved = structuredClone(next); },
    },
    config: { feeds: [] },
    doors: { person: { listItems: () => [], getItem: () => null }, agent: { listItems: () => [], getItem: () => null } },
    // Social discovery joined the sources status in 0b294c99; Social is off in this fixture.
    store: { events: new EventEmitter(), touch() { notifications += 1; }, choices: { isOn: () => false }, getFeedStatus: () => null },
    events: { emit() {}, on() {} },
    now: () => NOW,
    // The sources module keeps made transcripts in the data folder.
    dataDir: mkdtempSync(path.join(os.tmpdir(), 'cp-favourites-')),
  };
  const mod = await sourcesModule.start(ctx);
  try {
    const getFavs = mod.routes.find((r) => r.method === 'GET' && r.path === '/api/sources/favourites');
    const postFavs = mod.routes.find((r) => r.method === 'POST' && r.path === '/api/sources/favourites');
    assert.equal(getFavs.door, 'person');
    assert.equal(postFavs.door, 'person');

    assert.deepEqual((await getFavs.handle({})).body, { favourites: [] });
    assert.deepEqual((await postFavs.handle({ body: { name: 'Alder Weekly', on: true } })).body, { ok: true, favourites: ['Alder Weekly'] });
    assert.deepEqual((await postFavs.handle({ body: { name: 'Maya Lin', on: true } })).body, { ok: true, favourites: ['Alder Weekly', 'Maya Lin'] });
    assert.deepEqual(mod.status({ name: 'person' }), { favourites: ['Alder Weekly', 'Maya Lin'], networks: [], discovery: { off: true, topics: [] } });
    assert.deepEqual(mod.status({ name: 'agent' }), {});

    assert.deepEqual((await postFavs.handle({ body: { name: 'alder weekly', on: false } })).body, { ok: true, favourites: ['Maya Lin'] });
    assert.deepEqual(saved.favourites, ['Maya Lin']);
    assert.equal(notifications, 3, 'each saved preference refreshes the snapshot');
  } finally {
    mod.stop?.();
  }
});
