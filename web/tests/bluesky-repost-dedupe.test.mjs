import assert from 'node:assert/strict';
import test from 'node:test';

import { renderDesignFeedRow } from '../src/places/feed/design-row.js';
import { renderFeedCard } from '../src/places/feed/cards.js';
import { sourceMenuDataFor } from '../src/places/feed/sourceFilter.js';
import { renderTypeRow } from '../src/places/feed/type-row.js';
import { computeVisibleItems } from '../src/shared/lists.js';
import { createStore } from '../src/state/store.js';
import { daysAgo, launch } from './server-sources-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const API = 'https://public.api.bsky.app/xrpc';
const FEED = `${API}/app.bsky.feed.getAuthorFeed`;
const PROFILE_URL = `${API}/app.bsky.actor.getProfile`;

const ALICE_DID = 'did:plc:alice111111';
const BOB_DID = 'did:plc:bob22222222';
const CAROL_DID = 'did:plc:carol333333';
const DAVE_DID = 'did:plc:dave4444444';
const ALICE = { did: ALICE_DID, handle: 'alice.example', displayName: 'Alice' };
const BOB = { did: BOB_DID, handle: 'bob.example', displayName: 'Bob' };
const CAROL = { did: CAROL_DID, handle: 'carol.example', displayName: 'Carol' };
const DAVE = { did: DAVE_DID, handle: 'dave.example', displayName: 'Dave' };

const ORIGINAL_POST = {
  uri: `at://${ALICE_DID}/app.bsky.feed.post/harbour1`,
  author: ALICE,
  record: { text: 'The morning ferry is back on the main pier after the storm.', createdAt: daysAgo(0.2) },
  indexedAt: daysAgo(0.2),
};

const SECOND_POST = {
  uri: `at://${CAROL_DID}/app.bsky.feed.post/harbour2`,
  author: CAROL,
  record: { text: 'Afternoon sailings remain on the regular half-hour schedule.', createdAt: daysAgo(0.1) },
  indexedAt: daysAgo(0.1),
};

test('Bluesky author post and followed repost appear once with Reposted by <name>; counts, Show N new, and Done agree', async (t) => {
  const pages = {
    [PROFILE_URL]: (url) => {
      if (url.includes('alice.example') || url.includes(encodeURIComponent(ALICE_DID))) return ALICE;
      if (url.includes('bob.example') || url.includes(encodeURIComponent(BOB_DID))) return BOB;
      if (url.includes('carol.example') || url.includes(encodeURIComponent(CAROL_DID))) return CAROL;
      if (url.includes('dave.example') || url.includes(encodeURIComponent(DAVE_DID))) return DAVE;
      return { status: 404 };
    },
    [FEED]: (url) => {
      if (url.includes(encodeURIComponent(ALICE_DID))) return { feed: [{ post: ORIGINAL_POST }] };
      if (url.includes(encodeURIComponent(BOB_DID))) {
        return {
          feed: [{
            post: ORIGINAL_POST,
            reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: BOB, indexedAt: daysAgo(0.15) },
          }],
        };
      }
      if (url.includes(encodeURIComponent(CAROL_DID))) return { feed: [{ post: SECOND_POST }] };
      if (url.includes(encodeURIComponent(DAVE_DID))) {
        return {
          feed: [{
            post: SECOND_POST,
            reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: DAVE, indexedAt: daysAgo(0.05) },
          }],
        };
      }
      return { feed: [] };
    },
  };

  const { ask, store, refresh } = await launch(t, { pages });
  await ask('/api/sources/add', { address: '@alice.example' });
  await ask('/api/sources/add', { address: '@bob.example' });

  const state1 = await refresh();
  const bskyItems = state1.items.filter((i) => i.extra?.network === 'Bluesky');
  assert.equal(bskyItems.length, 1, 'same Bluesky post + repost emitted once, not twice');
  const [only] = bskyItems;
  assert.equal(only.author, 'Alice');
  assert.equal(only.extra?.repostedBy, 'Bob');
  assert.equal(only.sourceUrl, `https://bsky.app/profile/${ALICE_DID}/post/harbour1`);

  // Verify Feed > Social > Bluesky visible items and menu counts both report 1.
  const viewState = {
    ...state1,
    section: 'social',
    statusFilter: 'active',
    socialNetwork: 'bluesky',
    query: '',
    feed: { ...(state1.feed || {}), favourites: [], presentation: 'list', sourceFilter: null },
    server: { ...(state1.server || {}), sources: { networks: ['bluesky', 'mastodon'] } },
  };
  const visible = computeVisibleItems(viewState);
  assert.equal(visible.length, 1, 'Bluesky list shows the post once');
  const menu = sourceMenuDataFor(viewState);
  assert.equal(menu.total, 1, 'source menu total agrees (1)');
  assert.equal(menu.networks.find((n) => n.id === 'bluesky')?.count, 1, 'Bluesky network badge count agrees (1)');

  // Verify every Feed row/card renderer shows "Reposted by Bob" on that one row.
  for (const presentation of ['list', 'cards', '']) {
    const html = renderDesignFeedRow({ ...viewState, isServerMode: true, feed: { favourites: [], presentation } }, only);
    assert.match(html, /Reposted by Bob/, `design row (${presentation || 'default'}) shows Reposted by Bob`);
  }
  assert.match(renderTypeRow({ ...viewState, isServerMode: false }, only), /Reposted by Bob/);
  assert.match(renderFeedCard({ ...viewState, isServerMode: true, podcast: { playingId: null } }, only), /Reposted by Bob/);

  // Verify "Show N new" counts the arriving second post + its repost as 1 new item (not 2).
  // Include 12 baseline items so the Feed edition holds new arrivals in "Show N new" rather than auto-releasing.
  const filler = Array.from({ length: 12 }, (_, i) => ({
    id: `feed-fill-${String(i).padStart(2, '0')}`,
    kind: 'reading',
    module: 'feeds',
    status: 'active',
    title: `Baseline article ${i}`,
    author: 'Gazette',
    sourceLabel: 'Gazette',
    sourceUrl: `https://gazette.example/art-${i}`,
    excerpt: 'Baseline excerpt',
    body: 'Baseline body',
    publishedAt: Date.now() - (i + 1) * 3_600_000,
    timestampLabel: '1h',
    avatarInitials: 'GA',
    avatarTone: 'teal',
    sortOrder: i + 10,
  }));
  let currentServerItems = [...state1.items, ...filler];
  const adapter = {
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }),
    load: async () => ({
      info: { mode: 'server', label: 'Server', readOnly: false },
      items: currentServerItems,
      chosen: { modules: [{ id: 'feeds', on: true }, { id: 'social', on: true }], sources: { feeds: true, social: true } },
      sources: { favourites: [], networks: ['bluesky', 'mastodon'] },
    }),
    sync: async () => adapter.load(),
    saveItems: async () => {},
    reset: async () => adapter.load(),
  };
  const clientStore = createStore(adapter, { storage: memoryStorage(), now: () => Date.now() });
  await clientStore.init();
  clientStore.setSection('feed');

  // Now SECOND_POST arrives BOTH from Carol and as Dave's repost at the same time.
  await ask('/api/sources/add', { address: '@carol.example' });
  await ask('/api/sources/add', { address: '@dave.example' });
  const state2 = await refresh();
  const bskyAfter = state2.items.filter((i) => i.extra?.network === 'Bluesky');
  assert.equal(bskyAfter.length, 2, 'two distinct posts total (each shown once despite both being reposted)');
  assert.deepEqual(bskyAfter.map((i) => i.extra?.repostedBy).sort(), ['Bob', 'Dave']);

  currentServerItems = [...state2.items, ...filler];
  await clientStore.syncServer();
  const afterSync = clientStore.getState();
  assert.equal(afterSync.feed?.newCount, 1, 'Show N new reports 1 new item (not 2) when author post + repost arrive together');
  const shownBsky = afterSync.visibleItems.filter((i) => i.extra?.network === 'Bluesky').length;
  assert.equal(shownBsky + afterSync.feed.newCount, 2, 'visible + Show N new agrees with deduplicated count (2)');

  clientStore.showNewInFeed();
  const afterShow = clientStore.getState();
  assert.equal(afterShow.feed?.newCount, 0);
  assert.equal(afterShow.visibleItems.filter((i) => i.extra?.network === 'Bluesky').length, 2, 'clicking Show 1 new reveals the second post once');

  // Marking the single shown item Done must not let the hidden repost resurface as active.
  store.toggleDone(only.id);
  await store.syncServer();
  const activeBsky = store.getState().items.filter((i) => i.extra?.network === 'Bluesky' && i.status === 'active');
  assert.equal(activeBsky.length, 1, 'marked-done post stays done and its duplicate repost does not resurface as active');
  assert.notEqual(activeBsky[0].id, only.id);
});
