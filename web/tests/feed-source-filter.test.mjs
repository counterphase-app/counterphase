/**
 * Decision 9: Source filter in the four Feed lists (All, Read, Listen & watch, Social); Saved is in the Library, with kinds,,
 * working together with the text filter, Esc / × clearing, menu counts, carry-over across Feed lists,
 * reset on leaving Feed, and windowed lists. Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { parseFeed } from '../server/feed-parser.mjs';
import { moduleForFeed, mostlyKind } from '../server/item-modules.mjs';
import { FIELDS, PRESS } from '../src/agent/table.js';
import { socialNetworkOf } from '../src/places/feed/socialNetworks.js';
import { handleKeydown } from '../src/frame/keyboard.js';
import { renderMain } from '../src/frame/list.js';
import { renderListHead } from '../src/frame/listHead.js';
import { MENUS } from '../src/frame/menus.js';
import {
  collectSourceMenuData,
  renderFeedSourceButton,
  renderSourceMenuBody,
  sourceFilterForItem,
  sourceMenuDataFor,
} from '../src/places/feed/sourceFilter.js';
import { computeListCandidates } from '../src/shared/lists.js';
import { createStore } from '../src/state/store.js';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const NOW = new Date(2026, 11, 21, 12, 0).getTime();

const item = (id, more = {}) => ({
  id,
  kind: 'reading',
  itemType: 'article',
  status: 'active',
  pinned: false,
  read: false,
  saved: false,
  title: `Title ${id}`,
  gist: `Summary ${id}`,
  body: `Body text for ${id}.`,
  sourceLabel: 'Harbour Journal',
  author: 'Rosa Bell',
  avatarInitials: 'HJ',
  avatarTone: 'world',
  timestampLabel: '2 h',
  publishedAt: NOW - 3600_000,
  sortOrder: 1,
  priority: 'normal',
  ...more,
});

function makeServerAdapter(items, { networks = ['bluesky', 'mastodon'], favourites = ['Harbour Journal'] } = {}) {
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false },
    items,
    chosen: {
      modules: [
        { id: 'feeds', on: true },
        { id: 'podcasts', on: true },
        { id: 'youtube', on: true },
        { id: 'social', on: true },
        { id: 'mail', on: true },
      ],
      sources: { feeds: 5, podcasts: 2, youtube: 2, social: 2 },
    },
    sources: { favourites, networks },
    x: { enabled: false },
  });
  return {
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }),
    load,
    sync: load,
    saveItems: async () => {},
    reset: load,
  };
}

function makeWorldItems() {
  return [
    item('a1', { kind: 'reading', sourceLabel: 'Harbour Journal', title: 'Clock tower repairs', publishedAt: NOW - 1000 }),
    item('a2', { kind: 'reading', sourceLabel: 'Harbour Journal', title: 'Winter tide schedule', publishedAt: NOW - 2000 }),
    item('a3', { kind: 'reading', sourceLabel: 'The Estuary Post', title: 'Footbridge clockwork', publishedAt: NOW - 3000 }),
    item('p1', { kind: 'podcast', media: { url: 'https://tide.example/1.mp3', mimeType: 'audio/mpeg' }, itemType: 'podcast', sourceLabel: 'The Long Tide', author: 'Ines Marlow', title: 'Tide tables episode', publishedAt: NOW - 4000 }),
    item('v1', { kind: 'video', media: { url: 'https://boats.example/1.mp4', mimeType: 'video/mp4' }, itemType: 'video', sourceLabel: 'Slow Boats', author: 'Slow Boats', title: 'Harbour wall walk', publishedAt: NOW - 5000 }),
    item('s1', { kind: 'social', itemType: 'post', sourceLabel: 'Rosa Bell', author: 'Rosa Bell', title: 'Quay note on Mastodon', body: 'Clock note', extra: { network: 'Mastodon' }, publishedAt: NOW - 6000 }),
    item('s2', { kind: 'social', itemType: 'post', sourceLabel: 'Noor Halden', author: 'Noor Halden', title: 'Ferry note on Bluesky', body: 'Ferry update', extra: { network: 'Bluesky' }, publishedAt: NOW - 7000 }),
    item('sv1', { kind: 'reading', saved: true, sourceLabel: 'Harbour Journal', title: 'Saved clock essay', publishedAt: NOW - 8000 }),
    item('sv2', { kind: 'reading', saved: true, sourceLabel: 'The Estuary Post', title: 'Saved bridge essay', publishedAt: NOW - 9000 }),
  ];
}

test('All sources button appears in the filter row of the four Feed lists (All, Read, Listen & watch, Social)', async () => {
  const storage = memoryStorage();
  const store = createStore(makeServerAdapter(makeWorldItems()), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();

  const lists = [
    ['All', () => store.setSection('feed')],
    ['Read', () => store.setSection('reading')],
    ['Listen & watch', () => store.setSection('podcast')],
    ['Social', () => store.setSection('social')],
  ];

  for (const [label, go] of lists) {
    go();
    const state = store.getState();
    const head = renderListHead(state, { storyFeed: true });
    assert.match(head, /class="sf"[^>]*data-menu="feedSources"/, `${label} renders the All sources button`);
    assert.match(head, /All sources/, `${label} shows All sources label`);
    const fieldIdx = head.indexOf('id="search-input"');
    const sfIdx = head.indexOf('data-menu="feedSources"');
    const viewIdx = head.indexOf('class="list-view-line"');
    assert.ok(fieldIdx < sfIdx && sfIdx < viewIdx, `${label} places All sources between filter field and Cards/List`);
  }
});

test('source filter narrows each of the four lists together with the text filter, and clears via × or Esc', async () => {
  const storage = memoryStorage();
  const store = createStore(makeServerAdapter(makeWorldItems()), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('feed');

  const harbour = sourceFilterForItem(makeWorldItems()[0]);
  const longTide = sourceFilterForItem(makeWorldItems()[3]);
  const rosa = sourceFilterForItem(makeWorldItems()[5]);

  // 1. All + text filter (a3 has 'clock' too but is from The Estuary Post, so excluded)
  // A saved item stays in All, with a filled bookmark.
  store.setFeedSource(harbour);
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['a1', 'a2', 'sv1']);
  assert.match(renderFeedSourceButton(store.getState()), /class="sf chip"[\s\S]*Harbour Journal[\s\S]*data-action="clear-feed-source"/);
  store.setQuery('clock');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['a1', 'sv1']);
  store.setQuery('');

  // 2. Read (carries Harbour Journal across Feed lists) + text filter
  store.setSection('reading');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['a1', 'a2', 'sv1']);
  store.setQuery('tide');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['a2']);
  store.setQuery('');

  // 3. Listen & watch: Harbour Journal has nothing here -> calm empty line with Show all sources
  store.setSection('podcast');
  assert.deepEqual(store.getState().visibleItems, []);
  const emptyListen = renderMain(store.getState(), true);
  assert.match(emptyListen, /Nothing from Harbour Journal in Listen &amp; watch\./);
  assert.match(emptyListen, /data-action="clear-feed-source"[^>]*>Show all sources<\/button>/);

  // Switch source to The Long Tide in Listen & watch + text filter
  store.setFeedSource(longTide);
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['p1']);
  store.setQuery('tables');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['p1']);
  store.setQuery('nope');
  assert.deepEqual(store.getState().visibleItems, []);
  store.setQuery('');

  // 4. Social: filter by network and by person + text filter
  store.setSection('social');
  store.setFeedSource({ kind: 'network', id: 'mastodon', label: 'Mastodon' });
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['s1']);
  store.setFeedSource(rosa);
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['s1']);
  store.setQuery('clock');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['s1']);
  store.setQuery('');

  // 5. Saved is the Library now: the source filter stays behind in Feed, the text filter works.
  store.goTo({ section: 'feed', status: 'saved' });
  assert.equal(store.getState().section, 'saved');
  assert.equal(store.getState().feed.sourceFilter, null);
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['sv1', 'sv2']);
  store.setQuery('clock');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['sv1']);
  store.setQuery('nope');
  assert.deepEqual(store.getState().visibleItems, []);
  store.setQuery('');

  // Clear via clearFeedSource (× button)
  store.setSection('reading');
  store.setFeedSource(harbour);
  store.clearFeedSource();
  assert.equal(store.getState().feed.sourceFilter, null);
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id).sort(), ['a1', 'a2', 'a3', 'sv1', 'sv2']);

  // Clear via Esc with focus in the list
  store.setSection('feed');
  store.setFeedSource(harbour);
  const inListTarget = { tagName: 'BUTTON', closest: (sel) => (sel === '[data-part="list"]' ? {} : null) };
  const handled = handleKeydown({ key: 'Escape', target: inListTarget, preventDefault() {} }, store);
  assert.equal(handled, true);
  assert.equal(store.getState().feed.sourceFilter, null);

  // Leaving Feed clears sourceFilter so returning to Feed starts unfiltered
  store.setFeedSource(harbour);
  assert.equal(store.getState().feed.sourceFilter?.name, 'Harbour Journal');
  store.setSection('today');
  assert.equal(store.getState().feed.sourceFilter, null);
  store.setSection('feed');
  assert.equal(store.getState().feed.sourceFilter, null);
});

test('menu counts come from in-browser items, show Networks only in All and Social, and cap at 8 with Find a source', async () => {
  const manySources = Array.from({ length: 12 }, (_, idx) =>
    item(`src-${idx}`, {
      kind: 'reading',
      sourceLabel: `Source ${String(idx + 1).padStart(2, '0')}`,
      publishedAt: NOW - idx * 1000,
    }),
  );
  const items = [
    ...manySources,
    item('s-m1', { kind: 'social', itemType: 'post', sourceLabel: 'Ada', author: 'Ada', extra: { network: 'Mastodon' }, publishedAt: NOW - 500 }),
    item('s-b1', { kind: 'social', itemType: 'post', sourceLabel: 'Lin', author: 'Lin', extra: { network: 'Bluesky' }, publishedAt: NOW - 600 }),
  ];
  const storage = memoryStorage();
  const store = createStore(makeServerAdapter(items, { networks: ['bluesky', 'mastodon'], favourites: ['Source 01'] }), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('feed');

  const allState = store.getState();
  const baseAll = computeListCandidates({ ...allState, feedParts: ['reading', 'podcast', 'video', 'social'] });
  const allData = collectSourceMenuData(allState, baseAll);
  assert.equal(allData.listLabel, 'All');
  assert.equal(allData.total, 14);
  assert.equal(allData.favouritesCount, 1);
  assert.deepEqual(allData.networks.map((n) => [n.label, n.count]), [['Bluesky', 1], ['Mastodon', 1]]);

  const collapsed = renderSourceMenuBody(allData, null);
  assert.equal(collapsed.showSearch, true, 'Find a source appears when there are more than 8 sources');
  assert.match(collapsed.listHtml, /<h4>Networks<\/h4>/);
  assert.match(collapsed.listHtml, /<h4>Sources in All<\/h4>/);
  assert.match(collapsed.listHtml, /Show all 14 sources/);

  const expanded = renderSourceMenuBody(allData, null, { expanded: true });
  assert.doesNotMatch(expanded.listHtml, /Show all 14 sources/);
  assert.match(expanded.listHtml, /Source 12/);

  const searched = renderSourceMenuBody(allData, null, { search: 'source 11' });
  assert.match(searched.listHtml, /Source 11/);
  assert.doesNotMatch(searched.listHtml, /Source 02/);

  // Read omits Networks
  store.setSection('reading');
  const readState = store.getState();
  const readData = collectSourceMenuData(readState, readState.visibleItems);
  assert.equal(readData.networks.length, 0, 'Networks section is omitted in Read');
  assert.match(renderSourceMenuBody(readData, null).listHtml, /<h4>Sources in Read<\/h4>/);

  // Social includes Networks
  store.setSection('social');
  const socialState = store.getState();
  const socialData = collectSourceMenuData(socialState, socialState.visibleItems);
  assert.equal(socialData.networks.length, 2, 'Networks section appears in Social');
});

test('source counts describe the current Feed edition and selected social network', async () => {
  const store = createStore(makeServerAdapter(makeWorldItems()));
  await store.init();
  store.setSection('feed');
  const base = store.getState();
  const edition = { first: ['a1'], rest: ['p1'] };
  const state = { ...base, feedParts: ['reading', 'podcast', 'video', 'social'], feed: { ...base.feed, edition } };
  assert.deepEqual(computeListCandidates(state).map(({ id }) => id).sort(), ['a1', 'p1']);
  assert.equal(sourceMenuDataFor(state).total, 2);
  assert.equal(sourceMenuDataFor({ ...state, feed: { ...base.feed, edition: { first: ['a1', 'a3'], rest: ['p1'] } } }).total, 3);
  store.setSection('social');
  store.setSocialNetwork('mastodon');
  const social = store.getState();
  assert.equal(computeListCandidates(social).length, 1);
  assert.equal(sourceMenuDataFor(social).total, 1);
});

test('row ··· menu offers "Only <source>" and agent table registers new controls', async () => {
  const storage = memoryStorage();
  const items = makeWorldItems();
  const store = createStore(makeServerAdapter(items), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('feed');
  const state = store.getState();
  const menu = MENUS.item({ store, state, el: { closest: () => null }, id: 'a1' });
  const tune = menu.entries.find((entry) => entry?.label === 'Tune…');
  const only = tune.submenu.find((entry) => entry?.label === 'Only Harbour Journal');
  assert.ok(only, 'Tune in the row menu includes Only Harbour Journal');
  only.act();
  assert.equal(store.getState().feed.sourceFilter?.name, 'Harbour Journal');
  assert.equal(PRESS['clear-feed-source'], 'see');
  assert.equal(FIELDS['feed-source-find'], 'see');
});

test('source filter works with windowed lists over 100 items without drawing off-screen rows', async () => {
  const many = Array.from({ length: 100 }, (_, i) => item(`w-${i}`, {
    kind: 'reading',
    sourceLabel: i % 2 === 0 ? 'Harbour Journal' : 'The Estuary Post',
    title: `Story ${i}`,
    publishedAt: NOW - i * 1000,
    feedPlace: { place: 'pick', rank: i },
  }));
  const storage = memoryStorage();
  const store = createStore(makeServerAdapter(many), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('reading');
  assert.equal(store.getState().visibleItems.length, 100);
  store.setFeedSource(sourceFilterForItem(many[0]));
  assert.equal(store.getState().visibleItems.length, 50);
  assert.ok(store.getState().visibleItems.every((entry) => entry.sourceLabel === 'Harbour Journal'));
  store.clearFeedSource();
  assert.equal(store.getState().visibleItems.length, 100);

  // Per-data-change cache: repeated opens reuse the same counts object; new data invalidates.
  const s = store.getState();
  const firstCounts = sourceMenuDataFor(s);
  assert.equal(sourceMenuDataFor(s), firstCounts, 'counts are cached per data change');
  assert.equal(firstCounts.total, 100);
  assert.notEqual(sourceMenuDataFor({ ...s, items: [...s.items] }), firstCounts, 'new items array invalidates cache');

  // Saved cache keys on readLater array identity: a status-only update replacing or removing a later Read Later entry updates Saved counts.
  const rl1 = { id: 'rl-1', kind: 'mail', status: 'active', saved: true, savedBucket: 'read-later', sourceLabel: 'First Sender', title: 'Kept mail' };
  const rl2 = { id: 'rl-2', kind: 'mail', status: 'active', saved: true, savedBucket: 'read-later', sourceLabel: 'Second Sender', title: 'Removed mail' };
  const rl3 = { id: 'rl-3', kind: 'mail', status: 'active', saved: true, savedBucket: 'read-later', sourceLabel: 'Third Sender', title: 'Replacement mail' };
  const savedItems = [];
  const savedBase = {
    ...s,
    section: 'feed',
    statusFilter: 'saved',
    items: savedItems,
    server: { ...s.server, mail: { ...(s.server?.mail || {}), readLater: [rl1, rl2] } },
  };
  const beforeUpdate = sourceMenuDataFor(savedBase);
  assert.equal(sourceMenuDataFor(savedBase), beforeUpdate, 'identical readLater array hits cache');
  assert.equal(beforeUpdate.sources.find((entry) => entry.name === 'Second Sender')?.count, 1);

  // Status-only update: same items array, same readLater length (2) and same first id (rl-1), but rl-2 replaced by rl-3.
  const replacedState = {
    ...savedBase,
    server: { ...savedBase.server, mail: { ...savedBase.server.mail, readLater: [rl1, rl3] } },
  };
  const afterReplace = sourceMenuDataFor(replacedState);
  assert.notEqual(afterReplace, beforeUpdate, 'new readLater array identity invalidates Saved cache');
  assert.equal(afterReplace.sources.find((entry) => entry.name === 'Second Sender'), undefined, 'removed Read Later sender drops out');
  assert.equal(afterReplace.sources.find((entry) => entry.name === 'Third Sender')?.count, 1);

  // Status-only update removing the later entry altogether drops the Saved total and source count.
  const removedState = {
    ...savedBase,
    server: { ...savedBase.server, mail: { ...savedBase.server.mail, readLater: [rl1] } },
  };
  const afterRemove = sourceMenuDataFor(removedState);
  assert.equal(afterRemove.total, 1);
  assert.equal(afterRemove.sources.find((entry) => entry.name === 'Third Sender'), undefined);
});

test('Mastodon RSS feeds file into Social, and photo credits or linked-video submitters do not inflate source counts', async () => {
  const now = new Date().toUTCString();
  const mastodonRss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Ars on Mastodon</title>
    <link>https://mastodon.social/@arstechnica</link>
    <item><guid>https://mastodon.social/@arstechnica/117826592888717907</guid>
      <link>https://mastodon.social/@arstechnica/117826592888717907</link>
      <description>A science post from Mastodon.</description><pubDate>${now}</pubDate></item>
  </channel></rss>`;
  const france24Rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>France 24</title>
    <link>https://www.france24.com/en/</link>
    <item><guid>f24-1</guid><title>European summit begins</title><link>https://www.france24.com/en/1</link>
      <source url="https://s.france24.com/media/photo.jpg">© Manuel Orbegozo, Reuters</source>
      <pubDate>${now}</pubDate></item>
    <item><guid>f24-2</guid><title>Trade figures released</title><link>https://www.france24.com/en/2</link>
      <source url="https://s.france24.com/media/photo2.jpg">© AFP</source>
      <pubDate>${now}</pubDate></item>
  </channel></rss>`;
  const hnRss = `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>News Hacker</title>
    <link>https://news.ycombinator.com/</link>
    <item><guid>hn-1</guid><title>An article link</title><link>https://example.org/a</link><dc:creator>alice</dc:creator><pubDate>${now}</pubDate></item>
    <item><guid>hn-2</guid><title>A video link [video]</title><link>https://www.youtube.com/watch?v=dQw4w9WgXcQ</link><dc:creator>Bender</dc:creator><pubDate>${now}</pubDate></item>
    <item><guid>hn-3</guid><title>Another video [video]</title><link>https://www.youtube.com/watch?v=abcdefghijk</link><dc:creator>xbmcuser</dc:creator><pubDate>${now}</pubDate></item>
    <item><guid>hn-4</guid><title>A linked post</title><link>https://x.com/example/status/1234567890</link><dc:creator>haunter</dc:creator><pubDate>${now}</pubDate></item>
  </channel></rss>`;

  const m = parseFeed(Buffer.from(mastodonRss), { url: 'https://mastodon.social/@arstechnica.rss' });
  const f = parseFeed(Buffer.from(france24Rss), { url: 'https://www.france24.com/en/rss' });
  const h = parseFeed(Buffer.from(hnRss), { url: 'https://hnrss.org/frontpage' });

  // 1. Mastodon RSS entries are kind: 'social' and belong to the social module / mastodon network.
  assert.equal(m.entries[0].kind, 'social');
  assert.equal(mostlyKind(m.entries), 'social');
  assert.equal(moduleForFeed('https://mastodon.social/@arstechnica.rss', mostlyKind(m.entries)), 'social');
  assert.equal(socialNetworkOf({ kind: 'social', sourceUrl: m.entries[0].url }), 'mastodon');

  // 2. France 24 photo-credit <source> tags are not turned into publisherName.
  assert.equal(f.entries[0].publisherName, undefined);
  assert.equal(f.entries[1].publisherName, undefined);

  // 3. All 3 feeds produce exactly 3 sources in the source filter menu (not 7).
  const feedItems = [
    ...m.entries.map((e, i) => item(`m${i}`, { kind: e.kind || 'reading', sourceLabel: m.title, author: e.author || m.title, sourceUrl: e.url, extra: e.extra })),
    ...f.entries.map((e, i) => item(`f${i}`, { kind: e.kind || 'reading', sourceLabel: e.publisherName || f.title, author: e.author || f.title, sourceUrl: e.url, extra: e.extra })),
    ...h.entries.map((e, i) => item(`h${i}`, { kind: e.kind || 'reading', itemType: e.kind === 'video' ? 'video' : 'article', sourceLabel: h.title, author: e.author || h.title, sourceUrl: e.url, extra: e.extra })),
  ];
  const storage = memoryStorage();
  const store = createStore(makeServerAdapter(feedItems, { networks: ['mastodon'] }), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('social');
  assert.equal(store.getState().visibleItems.length, 1, 'Mastodon RSS post appears in Social');
  store.setSection('feed');
  const menu = sourceMenuDataFor(store.getState());
  assert.deepEqual(menu.sources.map((s) => s.name).sort(), ['Ars on Mastodon', 'France 24', 'News Hacker']);
});
