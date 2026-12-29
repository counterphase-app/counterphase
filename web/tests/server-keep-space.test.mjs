/** Space used, and clearing what can be made again apart from what can't. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createAiModule } from '../server/modules/ai/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import { renderSpace } from '../src/places/keep/views.js';
import { article, DAY, letter, openKeep, T0 } from './server-keep-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

test('each kind says how much it takes, and together they are the file', async (t) => {
  const app = await openKeep(t);
  const long = 'A long text. '.repeat(2000);
  await app.feed([article('a', T0, { body: long }), article('b', T0)]);
  await app.mail([letter('c', T0)]);
  await app.store.applyChanges({ notes: [{ id: 'note-local-1', title: 'Note', body: 'Text', status: 'active' }] });
  const of = () => Object.fromEntries(app.store.measure().map(({ id, bytes, count }) => [id, { bytes, count }]));
  assert.ok(of().feed.bytes > long.length && of().feed.bytes < long.length * 1.5);
  assert.deepEqual([of().feed.count, of().mail.count, of().notes.count, of().saved.count], [2, 1, 1, 0]);
  await app.change(app.find('a').id, { saved: true });
  assert.ok(of().saved.bytes > long.length && of().feed.bytes < 2000);
  await app.restart();
  const { size } = await fs.stat(path.join(app.dataDir, 'counterphase.db'));
  const total = app.store.measure().reduce((sum, { bytes }) => sum + bytes, 0);
  assert.ok(Math.abs(total - size) < size * 0.2, `${total} of ${size}`);
});

test('“Clear Saved” is one change that can be undone, and nothing is gone before that ends', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('a', T0), article('b', T0)]);
  for (const name of ['a', 'b']) await app.change(app.find(name).id, { saved: true });
  await app.live(100);
  assert.equal(await app.store.clearSaved(), 2);
  assert.deepEqual(app.titles(), []);
  const [row] = app.store.listChanges();
  assert.deepEqual([row.label, row.count], ['Took out of Saved', 2]);
  await app.live(29);
  await app.store.undoChange(row.n, () => assert.fail());
  assert.deepEqual(app.list().map(({ saved }) => saved), [true, true]);
});

test('the file becomes smaller after a lot went', async (t) => {
  const app = await openKeep(t);
  await app.feed(Array.from({ length: 25 }, (_, n) => article(`a${n}`, T0, { body: `${n} word `.repeat(60_000) })));
  await app.store.maintain();
  // Writes wait in the log until an idle checkpoint (d0b6cc00). The file is what it holds after one.
  await app.store.checkpointWal({ force: true });
  const size = async () => (await fs.stat(path.join(app.dataDir, 'counterphase.db'))).size;
  const before = await size();
  assert.ok(before > 8_000_000, String(before));
  await app.live(14);
  await app.restart();
  assert.ok((await size()) < before / 4, `${before} to ${await size()}`);
});

test('a feature offers what can be made again, and clearing it leaves everything else', async (t) => {
  const pictures = { id: 'pictures', start: async () => {
    let bytes = 500;
    return { caches: () => [{ id: 'small', name: 'Pictures', size: () => bytes, clear: async () => void (bytes = 0) }] };
  } };
  const app = await openReaders(t, {
    modules: [pictures, createAiModule({ tickMs: 20 }), keep],
    seed: async (store) => {
      await store.upsertItems('social:one', [{ externalId: 'a', kind: 'social', sourceLabel: 'Ada', title: 'Post', publishedAt: Date.now() - DAY }]);
      const [{ id }] = store.listSource('social:one').map(() => ({ id: 'x' }));
      store.saveRecords({ ai_state: { settings: { mode: 'off' }, progress: {} }, ai_results: { [id]: { at: 1, state: 'ok', summary: 'Short.' } } });
    },
  });
  const read = async () => (await app.person('/api/keep/space')).body;
  const first = await read();
  assert.deepEqual(first.caches.map(({ id, name }) => [id, name]), [['pictures.small', 'Pictures'], ['ai.results', 'Summaries and ratings by your AI']]);
  assert.ok(first.kinds.find(({ id }) => id === 'feed').bytes > 0 && first.kinds.some(({ id }) => id === 'backups'));
  const { body } = await app.person('/api/keep/caches/clear', { id: 'pictures.small' });
  assert.equal(body.caches[0].bytes, 0);
  await app.person('/api/keep/caches/clear', { id: 'ai.results' });
  assert.deepEqual(app.store.readRecords('ai_results'), {});
  assert.deepEqual(await app.titles(app.person), ['Post']);
  assert.equal((await app.person('/api/keep/caches/clear', { id: 'notes' })).status, 400);
  assert.equal((await app.agent('/api/keep/space')).status, 403);
  assert.equal((await app.agent('/api/keep/saved/clear', {})).status, 403);
});

test('Settings Space reports articles, pictures, server log, and backups, and Clear caches clears both reading caches', async (t) => {
  let itemId = '';
  const app = await openReaders(t, {
    modules: [reading, createAiModule({ tickMs: 20 }), keep],
    seed: async (store) => {
      await store.upsertItems('social:one', [{ externalId: 's1', kind: 'social', sourceLabel: 'Space', title: 'Space article', publishedAt: Date.now() - DAY }]);
      itemId = store.listSource('social:one')[0];
    },
  });
  assert.ok(itemId);
  // Write synthetic cached article, picture, backup, and log files on disk.
  await fs.mkdir(path.join(app.dataDir, 'articles'), { recursive: true });
  await fs.mkdir(path.join(app.dataDir, 'pictures'), { recursive: true });
  await fs.mkdir(path.join(app.dataDir, 'backups', 'daily'), { recursive: true });
  await fs.writeFile(path.join(app.dataDir, 'articles', `${itemId}.json`), JSON.stringify({ format: 'counterphase-article-1', url: 'https://space.example/s1', blocks: [], pictures: [], body: 'X'.repeat(5000) }));
  await fs.writeFile(path.join(app.dataDir, 'pictures', `${itemId}-0123456789ab-small.jpg`), Buffer.alloc(6000, 0xaa));
  await fs.writeFile(path.join(app.dataDir, 'backups', 'daily', 'sample.gz'), Buffer.alloc(4000, 0xbb));

  const before = (await app.person('/api/keep/space')).body;
  const artCache = before.caches.find(({ id }) => id === 'reading.articles');
  const picCache = before.caches.find(({ id }) => id === 'reading.pictures');
  const backupsKind = before.kinds.find(({ id }) => id === 'backups');
  const logKind = before.kinds.find(({ id }) => id === 'log');
  assert.ok(artCache && artCache.bytes >= 5000, `Expected articles cache size >= 5000, got ${JSON.stringify(artCache)}`);
  assert.ok(picCache && picCache.bytes >= 6000, `Expected pictures cache size >= 6000, got ${JSON.stringify(picCache)}`);
  assert.ok(backupsKind && backupsKind.bytes >= 4000, `Expected backups size >= 4000, got ${JSON.stringify(backupsKind)}`);
  assert.ok(logKind && typeof logKind.bytes === 'number', `Expected log kind entry, got ${JSON.stringify(logKind)}`);

  // Render Settings -> Space with non-zero log to check every disk user + Clear caches button.
  const html = renderSpace({ keep: { space: { ...before, kinds: before.kinds.map((k) => (k.id === 'log' ? { ...k, bytes: 2048 } : k)) } } });
  assert.match(html, /Server log/);
  assert.match(html, /Backups/);
  assert.match(html, /Cached articles/);
  assert.match(html, /Cached pictures/);
  assert.match(html, /data-action="clear-reading-caches"/);
  assert.match(html, /Clear caches/);

  // Clear both reading caches in one call; items and backups stay intact.
  const cleared = (await app.person('/api/keep/caches/clear', { ids: ['reading.articles', 'reading.pictures'] })).body;
  assert.equal(cleared.caches.find(({ id }) => id === 'reading.articles').bytes, 0);
  assert.equal(cleared.caches.find(({ id }) => id === 'reading.pictures').bytes, 0);
  assert.ok(cleared.kinds.find(({ id }) => id === 'backups').bytes >= 4000);
  assert.deepEqual(await app.titles(app.person), ['Space article']);
});
