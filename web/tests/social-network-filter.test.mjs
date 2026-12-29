/** Social network filter, and the kinds of Listen & watch in the same chips: visibility rules, filtering, remembered choice & fallback, empty state, and no-wrap geometry. */
import assert from 'node:assert/strict';
import test from 'node:test';

import sources from '../server/modules/sources/index.mjs';
import { peopleResultToEntries, topicResultToEntries } from '../server/modules/x/items.mjs';
import { renderListHead } from '../src/frame/listHead.js';
import {
  canFilterSocialNetworks,
  connectedSocialNetworks,
  effectiveSocialNetwork,
  shouldShowSocialNetworkFilter,
  socialNetworkOf,
} from '../src/places/feed/socialNetworks.js';
import { renderSourceMenuBody, sourceMenuDataFor } from '../src/places/feed/sourceFilter.js';
import { renderStories } from '../src/places/feed/story-view.js';
import { renderEmptyState } from '../src/shared/emptyState.js';
import { computeVisibleItems } from '../src/shared/lists.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { sortFeed } from './page-helpers.mjs';
import { openPaper } from './server-reading-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const NOW = new Date(2026, 11, 15, 10).getTime();

const makeItem = (id, more = {}) => ({
  id,
  kind: 'social',
  status: 'active',
  pinned: false,
  title: `Post ${id}`,
  gist: `Body ${id}`,
  body: `Body ${id}`,
  author: `Author ${id}`,
  sourceLabel: `Source ${id}`,
  avatarInitials: 'SO',
  avatarTone: 'today',
  timestampLabel: '10m',
  chips: [],
  sortOrder: 1,
  publishedAt: NOW - 600_000,
  ...more,
});

const FEED_PLACE = {
  id: 'feed',
  label: 'Feed',
  tone: 'world',
  sections: ['feed', 'reading', 'video', 'podcast', 'social'],
  parts: [
    { section: 'reading', label: 'Read' },
    { section: 'video', label: 'Watch' },
    { section: 'podcast', label: 'Listen' },
    { section: 'social', label: 'Social' },
  ],
};

function makeAdapter(items, { networks = ['bluesky', 'mastodon'], xEnabled = true } = {}) {
  let currentItems = items;
  let currentNetworks = networks;
  let currentXEnabled = xEnabled;
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false },
    items: currentItems,
    chosen: {
      modules: [
        { id: 'feeds', on: true },
        { id: 'social', on: true },
      ],
      sources: { feeds: true, social: true },
    },
    sources: { favourites: [], networks: [...currentNetworks] },
    x: { enabled: currentXEnabled },
  });
  return {
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }),
    load,
    sync: load,
    saveItems: async () => {},
    reset: load,
    setState({ items: nextItems, networks: nextNetworks, xEnabled: nextXEnabled }) {
      if (nextItems !== undefined) currentItems = nextItems;
      if (nextNetworks !== undefined) currentNetworks = nextNetworks;
      if (nextXEnabled !== undefined) currentXEnabled = nextXEnabled;
    },
  };
}

test('X module items carry network X and sources module reports connected social networks', () => {
  const peopleEntries = peopleResultToEntries({
    posts: [{ id: '1', handle: 'ada', displayName: 'Ada', text: 'Hello from X', kind: 'post', timeMs: NOW }],
  });
  assert.equal(peopleEntries[0].extra.network, 'X');
  assert.equal(socialNetworkOf({ kind: 'social', extra: peopleEntries[0].extra }), 'x');

  const topicEntries = topicResultToEntries(
    { id: 't1', label: 'Design', query: 'design' },
    { posts: [{ id: '2', handle: 'lin', gist: 'Notes', text: 'Notes', kind: 'post', timeMs: NOW }], summary: '', keyPoints: [] },
  );
  assert.equal(topicEntries[0].extra.network, 'X');

  const summaryEntries = topicResultToEntries(
    { id: 't2', label: 'Bikes', query: 'bikes' },
    { posts: [], headline: 'Bikes summary', summary: 'Summary text', keyPoints: ['One'] },
  );
  assert.deepEqual(summaryEntries, [], 'a summary of a topic is not a post');
});

test('visibility rules: shown only when Social is selected and 2+ networks are connected', () => {
  const items = [
    makeItem('x1', { extra: { network: 'X' } }),
    makeItem('b1', { extra: { network: 'Bluesky' } }),
    makeItem('b2', { extra: { network: 'Bluesky' } }),
  ];
  const base = {
    place: FEED_PLACE,
    section: 'social',
    statusFilter: 'active',
    query: '',
    view: { hasFilter: false },
    items,
    feed: { socialNetwork: 'all', showsTrending: true },
    server: { sources: { networks: ['bluesky'] }, x: { enabled: true } },
    isServerMode: true,
    isReadOnly: false,
  };

  // 0 connected networks -> hidden
  const none = { ...base, server: { sources: { networks: [] }, x: { enabled: false } } };
  assert.equal(canFilterSocialNetworks(none), false);
  assert.equal(shouldShowSocialNetworkFilter(none), false);
  assert.doesNotMatch(renderListHead(none), /social-networks-wrap/);

  // 1 connected network -> hidden
  const one = { ...base, server: { sources: { networks: ['bluesky'] }, x: { enabled: false } } };
  assert.equal(canFilterSocialNetworks(one), false);
  assert.equal(shouldShowSocialNetworkFilter(one), false);
  assert.doesNotMatch(renderListHead(one), /social-networks-wrap/);

  // 2+ connected networks, but section is Feed (All) or Read -> collapsed, no chips
  for (const section of ['feed', 'reading', 'video', 'podcast']) {
    const other = { ...base, section };
    assert.equal(shouldShowSocialNetworkFilter(other), false);
    const html = renderListHead(other);
    assert.doesNotMatch(html, /data-action="social-network"/);
  }

  // 2 connected networks (X + Bluesky) in Social -> shown, ordered All · X · Bluesky, no Mastodon, counts > 0 only, never on All
  assert.equal(shouldShowSocialNetworkFilter(base), true);
  assert.deepEqual(connectedSocialNetworks(base), ['x', 'bluesky']);
  const html = renderListHead(base);
  assert.match(html, /social-networks-wrap is-open/);
  assert.match(html, /data-network="all" aria-pressed="true">All<\/button>/);
  assert.match(html, /data-network="x" aria-pressed="false">X <span class="social-network-count">1<\/span><\/button>/);
  assert.match(html, /data-network="bluesky" aria-pressed="false">Bluesky <span class="social-network-count">2<\/span><\/button>/);
  assert.doesNotMatch(html, /data-network="mastodon"/);
  // No logos or SVGs inside chips
  const chipsBlock = html.match(/class="social-networks"[^>]*>[\s\S]*?<\/div>/)?.[0];
  assert.ok(chipsBlock);
  assert.doesNotMatch(chipsBlock, /<svg/);
  // Placed directly under type row (.pills) and before List/Cards/Flow (.feed-look)
  assert.ok(html.indexOf('class="pills"') < html.indexOf('class="social-networks-wrap is-open"'));
});

test('filtering: filters Social items by selected network and leaves Feed All unfiltered', () => {
  const items = [
    makeItem('r1', { kind: 'reading', title: 'Article' }),
    makeItem('x1', { extra: { network: 'X' } }),
    makeItem('b1', { extra: { network: 'Bluesky' } }),
    makeItem('m1', { extra: { network: 'Mastodon' } }),
  ];
  const base = {
    section: 'social',
    statusFilter: 'active',
    query: '',
    items,
    feedParts: ['reading', 'social'],
    feed: { socialNetwork: 'all' },
    server: { sources: { networks: ['bluesky', 'mastodon'] }, x: { enabled: true } },
  };

  const ids = (state) => computeVisibleItems(state).map(({ id }) => id);
  assert.deepEqual(ids(base), ['b1', 'm1', 'x1']);
  assert.deepEqual(ids({ ...base, feed: { socialNetwork: 'x' } }), ['x1']);
  assert.deepEqual(ids({ ...base, feed: { socialNetwork: 'bluesky' } }), ['b1']);
  assert.deepEqual(ids({ ...base, feed: { socialNetwork: 'mastodon' } }), ['m1']);

  // Type row "All" (section: 'feed') is not filtered by socialNetwork
  assert.deepEqual(ids({ ...base, section: 'feed', feed: { socialNetwork: 'bluesky' } }), ['b1', 'm1', 'r1', 'x1']);
});

test('remembered choice per device, preserved across type row All, and fallback when disconnected', async () => {
  const storage = memoryStorage();
  const items = [
    makeItem('r1', { kind: 'reading', title: 'Article' }),
    makeItem('x1', { extra: { network: 'X' } }),
    makeItem('b1', { extra: { network: 'Bluesky' } }),
    makeItem('m1', { extra: { network: 'Mastodon' } }),
  ];
  const adapter = makeAdapter(items, { networks: ['bluesky', 'mastodon'], xEnabled: true });
  const opts = { themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null };

  const store = createStore(adapter, opts);
  await store.init();
  store.setSection('social');
  store.setSocialNetwork('bluesky');
  assert.equal(store.getState().feed.socialNetwork, 'bluesky');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['b1']);

  // Switching to type row "All" (feed) does not reset the remembered social network
  store.setSection('feed');
  assert.equal(store.getState().feed.socialNetwork, 'bluesky');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['b1', 'm1', 'r1', 'x1']);

  // Returning to Social keeps Bluesky selected
  store.setSection('social');
  assert.equal(store.getState().feed.socialNetwork, 'bluesky');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['b1']);

  // A new store on the same device remembers Bluesky
  const secondStore = createStore(adapter, opts);
  await secondStore.init();
  secondStore.setSection('social');
  assert.equal(secondStore.getState().feed.socialNetwork, 'bluesky');
  assert.deepEqual(secondStore.getState().visibleItems.map(({ id }) => id), ['b1']);

  // Disconnecting Bluesky falls back to All
  adapter.setState({ networks: ['mastodon'], xEnabled: true });
  await secondStore.syncServer();
  assert.equal(secondStore.getState().feed.socialNetwork, 'all');
  assert.equal(effectiveSocialNetwork(secondStore.getState()), 'all');
  assert.deepEqual(secondStore.getState().visibleItems.map(({ id }) => id), ['b1', 'm1', 'x1']);
});

test('empty state uses Comms final words and plain Show all networks link', async () => {
  const storage = memoryStorage();
  const items = [
    makeItem('x1', { extra: { network: 'X' } }),
    makeItem('m1', { extra: { network: 'Mastodon' } }),
  ];
  const adapter = makeAdapter(items, { networks: ['bluesky', 'mastodon'], xEnabled: true });
  const store = createStore(adapter, { themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null });
  await store.init();
  store.setSection('social');
  store.setSocialNetwork('bluesky');

  const state = store.getState();
  assert.deepEqual(state.visibleItems, []);
  const headHtml = renderListHead(state);
  // Count omitted when 0
  assert.match(headHtml, /data-network="bluesky" aria-pressed="true">Bluesky<\/button>/);

  const emptyHtml = renderEmptyState(state);
  assert.match(emptyHtml, /Nothing new from Bluesky\./);
  assert.match(emptyHtml, /class="empty-link" data-action="social-network" data-network="all">Show all networks<\/button>/);

  // Clicking Show all networks resets to All
  store.setSocialNetwork('all');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['m1', 'x1']);
});

test('Listen & watch: All, Podcasts and Videos with counts, for every section, with a source, remembered, and in the menu', async () => {
  const storage = memoryStorage();
  const media = (id, kind, author, more = {}) => makeItem(id, { kind, author, sourceLabel: author, media: { url: `https://media.example/${id}`, mimeType: kind === 'video' ? 'video/mp4' : 'audio/mpeg' }, durationSec: 600, ...more });
  const items = [
    media('p1', 'podcast', 'Slack Water', { positionSec: 200 }), media('p2', 'podcast', 'Slack Water'), media('p3', 'podcast', 'Harbour Films'),
    media('v1', 'video', 'Harbour Films', { positionSec: 200 }), media('v2', 'video', 'Harbour Films'), media('v3', 'video', 'Harbour Films'),
    makeItem('r1', { kind: 'reading' }),
  ];
  const opts = { themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null };
  const open = async (list = items) => {
    const adapter = makeAdapter(list);
    const { load } = adapter;
    adapter.load = adapter.sync = async () => { const data = await load(); return { ...data, chosen: { modules: ['feeds', 'podcasts', 'youtube'].map((id) => ({ id, on: true })), sources: { feeds: true, podcasts: true, youtube: true } } }; };
    const store = createStore(adapter, opts);
    await store.init();
    store.setSection('podcast');
    return store;
  };
  const store = await open();
  const ids = () => store.getState().visibleItems.map(({ id }) => id).sort();
  const chips = () => [...renderListHead(store.getState()).matchAll(/data-action="media-kind" data-kind="(\w+)" aria-pressed="(\w+)">(.*?)<\/button>/g)].map(([, , on, text]) => `${text.replace(/<[^>]+>/g, '')}${on === 'true' ? ' *' : ''}`);
  const menu = () => [...renderSourceMenuBody(sourceMenuDataFor(store.getState()), null).listHtml.matchAll(/<h4>(.*?)<\/h4>|data-sf-kind="source"[\s\S]*?class="opt-lb">(.*?)<\/span>[\s\S]*?<em>(\d+)/g)].map(([, title, name, count]) => title || `${name} ${count}`);
  assert.deepEqual(chips(), ['All 6 *', 'Podcasts 3', 'Videos 3']);
  assert.deepEqual(menu(), ['Podcasts', 'Slack Water 2', 'Video channels', 'Harbour Films 4']);
  assert.match(renderStories(store.getState()), /id="listen-continue">Continue <span class="mute">2</);

  store.setMediaKind('podcast');
  assert.deepEqual(ids(), ['p1', 'p2', 'p3']);
  assert.deepEqual(chips(), ['All 6', 'Podcasts 3 *', 'Videos 3']);
  assert.deepEqual(menu(), ['Podcasts', 'Slack Water 2', 'Harbour Films 1']);
  const html = renderStories(store.getState());
  assert.match(html, /id="listen-continue">Continue <span class="mute">1</);
  assert.match(html, /id="listen-new">New <span class="mute">2</);

  store.setFeedSource({ kind: 'source', key: 'harbour films', name: 'Harbour Films' });
  assert.deepEqual(ids(), ['p3']);
  assert.deepEqual(chips(), ['All 4', 'Podcasts 1 *', 'Videos 3']);
  assert.doesNotMatch(renderStories(store.getState()), /listen-continue/, 'an empty section is not there');
  store.setQuery('p3');
  assert.deepEqual(ids(), ['p3']);
  store.setQuery('');
  store.clearFeedSource();

  store.setSection('feed');
  assert.ok(ids().includes('v2'), 'the other lists are whole');
  const again = await open(items.filter(({ kind }) => kind !== 'podcast'));
  assert.equal(again.getState().feed.mediaKind, 'podcast', 'remembered in this browser');
  assert.match(renderStories(again.getState()), /No podcasts here yet\.<\/p>.*data-action="media-kind" data-kind="all">Show all</);
  again.setMediaKind('video');
  assert.equal(again.getState().visibleItems.length, 3);
});

test('no wrap and horizontal scroll geometry in headless Chrome at 1280 and 390', { skip: NO_BROWSER }, async (t) => {
  const fakeX = {
    id: 'x',
    async start() {
      return {
        status: (door) => (door?.name === 'person' ? { enabled: true } : undefined),
        sources: () => [{ id: 'social:x:favourites', title: 'X via Grok', type: 'social' }],
      };
    },
  };
  const paperPages = await openPaper(t, {
    entries: [{ id: 'article-1', title: 'Morning article', hoursAgo: 1 }],
    modules: [fakeX],
  });
  // Follow real Bluesky and Mastodon accounts through the real sources module
  const followRes = await paperPages.person('/api/sources/follow', {
    accounts: [
      { id: 'social:bluesky:did:plc:ada12345', type: 'bluesky', host: 'public.api.bsky.app', accountId: 'did:plc:ada12345', handle: '@ada.bsky.social', title: 'Ada' },
      { id: 'social:mastodon:mastodon.social:lin', type: 'mastodon', host: 'mastodon.social', accountId: '42', handle: '@lin@mastodon.social', title: 'Lin' },
    ],
  });
  assert.equal(followRes.status, 200);

  // The page shows what is recent by the real clock, so these are too.
  const now = Date.now();
  await paperPages.store.upsertItems('social:x:favourites', [
    { externalId: 'x-1', kind: 'social', sourceLabel: 'X via Grok', author: 'Sam (@sam)', title: 'X post one', body: 'X post one body', publishedAt: now - 1000, extra: { network: 'X', via: 'grok-x' } },
  ]);
  await paperPages.store.upsertItems('social:bluesky:did:plc:ada12345', [
    { externalId: 'b-1', kind: 'social', sourceLabel: '@ada.bsky.social', author: 'Ada', title: 'Bluesky post one', body: 'Bluesky post one body', publishedAt: now - 2000, extra: { network: 'Bluesky' } },
    { externalId: 'b-2', kind: 'social', sourceLabel: '@ada.bsky.social', author: 'Ada', title: 'Bluesky post two', body: 'Bluesky post two body', publishedAt: now - 3000, extra: { network: 'Bluesky' } },
  ]);
  await paperPages.store.upsertItems('social:mastodon:mastodon.social:lin', [
    { externalId: 'm-1', kind: 'social', sourceLabel: '@lin@mastodon.social', author: 'Lin', title: 'Mastodon post one', body: 'Mastodon post one body', publishedAt: now - 4000, extra: { network: 'Mastodon' } },
  ]);

  const browser = await openBrowser({ flags: [
    '--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => browser.close());
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    const page = await browser.page(paperPages.origin + '/feed', { width, height,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(paperPages.token)})`,
    });
    await page.until(() => document.querySelector('.priority-list [data-feed-type]'));
    assert.equal(await page.run(() => document.querySelector('.feed-sort')?.getAttribute('aria-label')), 'Sort: Priority');
    await page.click('[data-menu="feedOptions"]');
    const overviewIdx = await page.until(() => [...document.querySelectorAll('[role^="menuitem"]')].find((el) => el.textContent.trim().startsWith('Overview'))?.dataset.index);
    await page.click(`[role^="menuitem"][data-index="${overviewIdx}"]`);
    await page.until(() => document.querySelector('.story-overview .story-entry'));
    await sortFeed(page, 'list');
    await page.until(() => document.querySelector('.priority-list [data-feed-type]'));
    assert.equal(await page.run(() => document.querySelectorAll('.social-network-chip').length), 0);
    await page.click('.feed-lists [data-action="nav"][data-section="social"]');
    await page.until(() => document.querySelectorAll('.social-network-chip').length === 4);

    // Left and Right walk the chips without choosing.
    const chosen = await page.run(() => { document.querySelector('.social-network-chip').focus(); return document.querySelector('.social-network-chip[aria-pressed="true"]').dataset.network; });
    await page.press('ArrowRight');
    assert.deepEqual(await page.run(() => [document.activeElement.dataset.network, document.querySelector('.social-network-chip[aria-pressed="true"]').dataset.network]), ['x', chosen]);
    // Select Bluesky
    await page.click('[data-action="social-network"][data-network="bluesky"]');
    await page.until(() => document.querySelector('[data-action="social-network"][data-network="bluesky"][aria-pressed="true"]'));

    const metrics = await page.run(() => {
      const filter = document.querySelector('.feed-lists').getBoundingClientRect();
      const row = document.querySelector('.social-networks').getBoundingClientRect();
      const selProbe = document.createElement('span');
      selProbe.style.backgroundColor = 'var(--sel)';
      document.body.append(selProbe);
      const selBg = getComputedStyle(selProbe).backgroundColor;
      selProbe.remove();
      const chips = [...document.querySelectorAll('.social-network-chip')].map((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          network: el.dataset.network,
          text: el.textContent.trim(),
          top: Math.round(box.top),
          height: Math.round(box.height),
          whiteSpace: style.whiteSpace,
          bg: style.backgroundColor,
          pressed: el.getAttribute('aria-pressed'),
        };
      });
      const titles = [...document.querySelectorAll('.priority-list .k-post .u2')].map((el) => el.textContent.trim());
      return { filterBottom: Math.round(filter.bottom), rowTop: Math.round(row.top), selBg, chips, titles };
    });

    assert.ok(metrics.rowTop >= metrics.filterBottom, `network filters appear below the Feed lists at ${width}px`);
    const tops = new Set(metrics.chips.map((c) => c.top));
    assert.equal(tops.size, 1, `all chips stay on one line with no wrap at ${width}px: ${JSON.stringify(metrics.chips)}`);
    for (const chip of metrics.chips) {
      assert.equal(chip.height, 28, `chip ${chip.network} is 28px tall at ${width}px`);
      assert.equal(chip.whiteSpace, 'nowrap', `chip ${chip.network} has nowrap at ${width}px`);
    }
    const bsky = metrics.chips.find((c) => c.network === 'bluesky');
    assert.equal(bsky.text, 'Bluesky 2');
    assert.equal(bsky.bg, metrics.selBg, 'selected chip uses the theme selection colour');
    assert.deepEqual(metrics.titles, ['Bluesky post one body', 'Bluesky post two body']);
    await page.close();
  }
});
