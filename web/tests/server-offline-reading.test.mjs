/** Already-fetched mail and articles can be read with no internet; pictures that need the network say so calmly. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { CounterphaseError } from '../server/errors.mjs';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import readingModule from '../server/modules/reading/index.mjs';
import { renderServerMail } from '../src/places/mail/message.js';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120)]);

test('already-fetched article is readable with no internet and uncached picture reports needsConnection calmly', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir, now: () => T0 });
  t.after(() => store.close());

  const feedUrl = 'https://harbour.example/feed';
  const articleUrl = 'https://harbour.example/stories/tide-notes';
  const pictureUrl = 'https://harbour.example/img/boat.png';
  await store.recordFetch(feedUrl, [{
    externalId: 'tide-notes',
    title: 'Tide notes for winter',
    author: 'Nora',
    excerpt: 'Short feed excerpt.',
    body: 'Short feed excerpt.',
    url: articleUrl,
    picture: pictureUrl,
    publishedAt: T0 - 60_000,
  }], { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1800_000, failures: 0, error: null });

  const itemId = store.listItems([{ url: feedUrl, title: 'Harbour' }])[0].id;
  let online = true;
  let fetches = 0;
  const longText = Array.from({ length: 120 }, (_, i) => `Harbour paragraph sentence number ${i + 1} describing winter mooring checks.`).join(' ');
  const html = `<!doctype html><html><body><article><h1>Tide notes for winter</h1><p>${longText}</p><img src="${pictureUrl}" alt="Harbour boat"></article></body></html>`;

  const started = await startModules([readingModule], {
    dataDir,
    store,
    doors: openDoors(store),
    now: () => T0,
    readConfig: async () => ({}),
    getFeeds: async () => [{ url: feedUrl, title: 'Harbour' }],
    fetchFn: async (url) => {
      fetches += 1;
      if (!online) throw new CounterphaseError('Could not reach the site.', 'unreachable');
      if (url === articleUrl) return { status: 200, url, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(html) };
      if (url === pictureUrl) return { status: 200, url, headers: { 'content-type': 'image/png' }, body: PNG };
      throw new CounterphaseError('Not found', 'not_found');
    },
    onWarning: assert.fail,
  });
  t.after(() => started.stop());

  const get = (route, query) => started.getRoutes(route).GET.handle({ query: new URLSearchParams(query), by: 'person' }).then((r) => r.body);

  // Fetch article while online so it is cached on disk.
  const first = await get('/api/reading/article', `id=${itemId}`);
  assert.equal(first.state, 'ready');
  assert.ok(first.blocks.length >= 1);
  const fetchesAfterFirst = fetches;

  // Go offline: re-reading the cached article makes ZERO network requests and succeeds immediately.
  online = false;
  const offlineArticle = await get('/api/reading/article', `id=${itemId}`);
  assert.equal(offlineArticle.state, 'ready');
  assert.equal(fetches, fetchesAfterFirst, 'cached article must not hit the network');

  // Uncached picture while offline returns { picture: null, needsConnection: true } calmly without crashing.
  const offlinePic = await get('/api/reading/picture', `id=${itemId}&size=large`);
  assert.deepEqual(offlinePic, { picture: null, needsConnection: true });

  // Back online: because offline failures are not cached for an hour, the picture now loads!
  online = true;
  const onlinePic = await get('/api/reading/picture', `id=${itemId}&size=large`);
  assert.match(onlinePic.picture || '', /^data:image\/png;base64,/);
});

test('already-fetched mail is readable with no internet and remote pictures say so calmly', async (t) => {
  const html = '<p>Meet at the north jetty at nine.</p><img src="https://pics.example/jetty.png" alt="North jetty">';
  const imap = await startImap(t, {
    messages: [{
      uid: 1,
      at: imapTime(T0 - 60_000),
      raw: message({ From: 'Odile <odile@farrow.example>', To: USER, Subject: 'North jetty', 'Content-Type': 'text/html; charset=utf-8' }, html),
    }],
  });
  let online = true;
  const app = await startModule(t, {
    dataDir: await tempDir(t),
    fetchFn: async () => {
      if (!online) throw new CounterphaseError('Could not reach the site.', 'unreachable');
      return { body: PNG };
    },
  });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  await until(() => app.items().length === 1, 'initial mail synced');
  const [item] = app.items();

  // Cut off both IMAP and HTTP completely (no internet).
  online = false;
  const imapConnsBefore = imap.connections;
  imap.stop();

  // Reading the cached mail body succeeds with ZERO IMAP calls!
  const detail = await app.call(`message?id=${item.id}`);
  assert.equal(imap.connections, imapConnsBefore, 'cached mail must not need IMAP');
  assert.match(detail.text, /north jetty/i);
  assert.equal(detail.pictures, 1);

  // Requesting remote pictures while offline does not throw or block; returns missing: 1.
  const pics = await app.call('pictures', { id: item.id });
  assert.equal(pics.missing, 1);

  // Reader HTML renders the cached body and calm offline picture note.
  const htmlOut = renderServerMail({
    network: { offline: true },
    server: { health: { offline: true } },
    mail: {
      details: { [item.id]: { ...detail, isLoaded: true } },
      pictures: { [item.id]: { found: pics.pictures, missing: pics.missing } },
      drafts: {},
      unfolded: [],
    },
    isReadOnly: false,
  }, item);
  assert.match(htmlOut, /Pictures need an internet connection\./);
  assert.match(htmlOut, /data-action="mail-pictures"/);
  assert.match(htmlOut, /north jetty/i);
});
