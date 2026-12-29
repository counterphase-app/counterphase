import test from 'node:test';
import assert from 'node:assert/strict';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { moduleForFeed, moduleOfItem } from '../server/item-modules.mjs';
import { startModules } from '../server/module-host.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createConfigFile } from '../server/config.mjs';
import { createSetupEngine } from '../server/setup-engine.mjs';
import { fakeCredentials, tempDir, T0 } from './server-mail-helpers.mjs';
import { daysAgo, launch, rss } from './server-sources-helpers.mjs';

const EPISODE = '<title>Episode 1</title><guid>e1</guid><enclosure url="https://cast.example/1.mp3" type="audio/mpeg" length="1"/>';
const ARTICLE = '<title>Article 1</title><guid>a1</guid><link>https://site.example/1</link>';
const VIDEO = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015"><title>Joinery</title><entry><id>yt:video:abc</id><yt:videoId>abcdefghijk</yt:videoId><title>Joint 1</title><link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/><published>${daysAgo(1)}</published></entry></feed>`;
const CHANNEL = `https://www.youtube.com/feeds/videos.xml?channel_id=UC${'a'.repeat(22)}`;

test('the module of a feed is stored when it is added, also in setup, and each item has it', async (t) => {
  const pages = { 'https://cast.example/feed': rss('Cast', EPISODE), 'https://site.example/feed': rss('Site', ARTICLE), 'https://www.youtube.com/feeds/videos.xml': VIDEO };
  const app = await launch(t, { pages });
  for (const address of ['https://cast.example/feed', 'https://site.example/feed', CHANNEL]) await app.ask('/api/sources/add', { address });
  const state = await app.refresh();
  assert.deepEqual(Object.fromEntries(state.items.map(({ title, module }) => [title, module])), { 'Episode 1': 'podcasts', 'Article 1': 'feeds', 'Joint 1': 'youtube' });

  const dataDir = await tempDir(t);
  const engine = createSetupEngine({ dataDir, detect: async () => ({ clis: [], local: [] }), findFeedFn: async (url) => ({ url, title: 'T', kind: url.includes('cast') ? 'podcast' : undefined }) });
  await engine.suggest({ feeds: ['https://cast.example/feed', 'https://site.example/feed', CHANNEL] });
  const { proposal } = await createConfigFile(dataDir).read();
  assert.deepEqual(proposal.feeds.map(({ module }) => module), ['podcasts', 'feeds', 'youtube']);
});

test('a feed from before learns its module from its entries, once', async (t) => {
  const pages = { 'https://cast.example/feed': rss('Cast', EPISODE) };
  const app = await launch(t, { pages, feeds: [{ url: 'https://cast.example/feed', title: 'Cast' }] });
  assert.equal((await app.refresh()).items[0].module, 'podcasts');
});

test('the module of an item, with and without a feed', () => {
  assert.equal(moduleForFeed('https://youtube.com.evil.example/feed'), 'feeds');
  const of = (item) => moduleOfItem(item);
  assert.deepEqual([
    of({ kind: 'mail', sourceId: 'mail:1' }), of({ kind: 'event', sourceId: 'mail:1' }), of({ kind: 'note' }), of({ kind: 'video', sourceId: 'social:x' }),
    of({ kind: 'reading', module: 'podcasts' }), of({ feedUrl: 'https://a.example/' }), of({ kind: 'something new' }),
  ], ['mail', 'calendar', 'notes', 'social', 'podcasts', 'feeds', null]);
});

test('calendars work without mail, with the accounts that were connected before', async (t) => {
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const body = Buffer.from(['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:a', 'SUMMARY:Rehearsal', 'DTSTART:20261214T090000Z', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  const start = async () => {
    const store = await openFeedStore({ dataDir, now: () => T0 });
    const features = await startModules([createCalendarModule({ credentials, tickMs: 5 })], {
      dataDir, store, doors: openDoors(store), now: () => T0, readConfig: async () => ({}), getFeeds: async () => [], onWarning: assert.fail, fetchFn: async (url) => ({ url, status: 200, headers: {}, body }),
    });
    return { store, features, stop: () => features.stop().then(() => store.close()) };
  };
  const first = await start();
  const { accounts } = (await first.features.getRoutes('/api/calendar/accounts').POST.handle({ by: 'person', body: { ai: 'none', url: 'https://calendar.example/x.ics', label: 'Family' } })).body;
  assert.deepEqual(accounts.map(({ type, label, items }) => [type, label, items]), [['calendar', 'Family', 1]]);
  await first.stop();
  const again = await start();
  assert.deepEqual(again.store.listItems([]).map(({ title, module }) => [title, module]), [['Rehearsal', 'calendar']]);
  assert.equal(again.features.checkSources([])[0].title, 'Family');
  await again.stop();
});

test('an event says which mail it came with', async (t) => {
  const store = await openFeedStore({ dataDir: await tempDir(t), now: () => T0 });
  t.after(() => store.close());
  await store.upsertItems('mail:1', [{ externalId: 'm', kind: 'mail', sourceLabel: 'Home', title: 'Invitation', publishedAt: T0 }]);
  const [mail] = store.listItems([]);
  await store.upsertItems('calendar:mail', [{ externalId: 'e', kind: 'event', sourceLabel: 'From mail', title: 'Dinner', publishedAt: T0, basedOn: [mail.id] }]);
  assert.deepEqual(store.findBasedOn(mail.id), [{ type: 'event', id: store.listItems([]).find(({ kind }) => kind === 'event').id }]);
});
