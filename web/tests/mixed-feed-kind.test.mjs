/**
 * A publication with articles, the odd audio episode and iTunes tags on the whole feed. Each entry is what it has itself:
 * only the one with sound is an episode. Older versions stored them all as episodes, and left more waiting to be imported.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';
import { libraryInProgressItems } from '../src/places/library/selectors.js';
import { mediaOf } from '../src/places/brief/board.js';
import { itemType } from '../src/shared/itemType.js';
import { daysAgo, launch, tempDir } from './server-sources-helpers.mjs';

const FEED = 'https://dispatch.example/feed';
const AUDIO = 7;
const entry = (n) => `<item><guid isPermaLink="false">${n}</guid><title>Dispatch ${n}</title><link>https://dispatch.example/p/${n}</link><description>Words of dispatch ${n}</description><pubDate>${new Date(daysAgo(n / 8)).toUTCString()}</pubDate>${
  n === AUDIO ? '<enclosure url="https://dispatch.example/7.mp3" length="9000" type="audio/mpeg"/>' : `<enclosure url="https://dispatch.example/${n}.jpg" length="0" type="image/jpeg"/>`}</item>`;
const XML = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>The Dispatch</title><link>https://dispatch.example/</link>
<itunes:author>The Dispatch</itunes:author><itunes:owner><itunes:name>The Dispatch</itunes:name><itunes:email>desk@dispatch.example</itunes:email></itunes:owner><itunes:block>Yes</itunes:block>
${Array.from({ length: 20 }, (_, n) => entry(n)).join('')}</channel></rss>`;

/** As the version before stored them: every entry an episode, and only one with sound. */
const asBefore = (n, days) => ({
  guid: String(n), url: `https://dispatch.example/p/${n}`, title: `Dispatch ${n}`, author: 'The Dispatch', excerpt: `Words of dispatch ${n}`,
  body: n % 2 ? 'This episode has no show notes.' : `Words of dispatch ${n}`, publishedAt: Date.parse(daysAgo(days)), kind: 'podcast',
  ...(n === AUDIO ? { media: { url: 'https://dispatch.example/7.mp3', mimeType: 'audio/mpeg' } } : {}),
});

/** One episode, everywhere that lists what can be played, and the rest articles. */
async function checkPage(app) {
  const { store } = app;
  await store.syncServer();
  const { items } = store.getState();
  assert.equal(items.length, 20);
  assert.deepEqual(items.filter((item) => itemType(item) !== 'article').map(({ title }) => title), ['Dispatch 7']);
  assert.deepEqual(items.filter(({ kind }) => kind !== 'reading').map(({ title }) => title), ['Dispatch 7']);
  assert.deepEqual([...new Set(items.map(({ body }) => /no show notes/.test(body)))], [false]);
  const state = { ...store.getState(), isServerMode: true };
  assert.deepEqual(mediaOf(state, items).map(({ title }) => title), ['Dispatch 7'], 'the Brief');
  // Also when something else calls an article an episode.
  const silent = { ...items.find(({ kind }) => kind === 'reading'), kind: 'podcast', positionSec: 60, durationSec: 600 };
  assert.deepEqual(mediaOf({ ...state, items: [silent] }, [silent]), []);
  assert.deepEqual(libraryInProgressItems({ ...state, items: [silent] }), []);
  store.setSection('podcast');
  assert.deepEqual(store.getState().visibleItems.map(({ title }) => title), ['Dispatch 7'], 'Feed › Listen & watch');
  const { sources: [source] } = await app.ask('/api/sources/list');
  assert.deepEqual([source.type, 'prepareTranscripts' in source], ['feed', false], 'Settings');
}

test('a publication with one audio episode is a publication when it is followed', async (t) => {
  const app = await launch(t, { pages: { [FEED]: { headers: { 'content-type': 'application/rss+xml' }, body: XML } } });
  await app.ask('/api/sources/add', { address: FEED });
  await app.refresh();
  await checkPage(app);
});

test('what an older version stored as episodes is put right at the start, without the network', async (t) => {
  // Followed as a podcast, as the version before did.
  const first = await launch(t, { pages: { [FEED]: XML } });
  await first.ask('/api/sources/add', { address: FEED });
  await first.close();
  const settings = JSON.parse(await fs.readFile(path.join(first.dataDir, 'modules', 'sources.json'), 'utf8'));
  settings.feeds = settings.feeds.map((feed) => ({ ...feed, type: 'podcast', module: 'podcasts' }));

  const dataDir = await tempDir(t);
  await fs.mkdir(path.join(dataDir, 'modules'));
  await fs.writeFile(path.join(dataDir, 'modules', 'sources.json'), JSON.stringify(settings));
  let old = await openFeedStore({ dataDir });
  const waiting = Array.from({ length: 5 }, (_, n) => asBefore(100 + n, 60 + n));
  await old.recordFetch(FEED, [...Array.from({ length: 20 }, (_, n) => asBefore(n, n / 8)), ...waiting], { module: 'podcasts', lastSuccessAt: Date.now(), nextAttemptAt: Date.now() + 86_400_000, etag: '"old"' });
  assert.equal(old.listItems([{ url: FEED, title: 'The Dispatch' }]).filter(({ kind }) => kind === 'podcast').length, 20, 'all wrong first');
  await old.close();

  const app = await launch(t, { dataDir });
  await checkPage(app);
  assert.deepEqual(app.internet.requests, []);
  await app.close();

  // What was still waiting comes in as articles too. The next check reads the whole feed again.
  old = await openFeedStore({ dataDir });
  assert.deepEqual([old.getFeedStatus(FEED).module, old.getFeedStatus(FEED).etag], ['feeds', undefined]);
  await old.backfillFeed([FEED]);
  const all = old.listItems([{ url: FEED, title: 'The Dispatch' }]);
  assert.deepEqual([all.length, all.filter(({ kind }) => kind === 'podcast').length, [...new Set(all.map(({ module }) => module))].join()], [25, 1, 'feeds']);
  await old.close();
});
