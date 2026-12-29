import test from 'node:test';
import assert from 'node:assert/strict';

import { hasUnsavedText, renderAppHtml } from '../src/ui/render.js';
import { launch, rss } from './server-sources-helpers.mjs';

const FEED = { url: 'https://site.example/feed', title: 'Site' };

test('a note needs no title, can be deleted, and comes back with undo after a refresh and on the server', async (t) => {
  const { store, refresh, dataDir, close } = await launch(t, { feeds: [FEED], pages: { [FEED.url]: rss('Site', '<title>One</title>') } });
  await refresh();
  const id = store.createNote({ title: '', body: '- Call the beekeeper\nabout spring' });
  const note = () => store.getState().items.find((item) => item.id === id);
  assert.equal(note().title, 'Call the beekeeper');
  const empty = store.createNote({ title: 'Only a title', body: '' });
  assert.equal(store.getState().items.find((item) => item.id === empty).body, '');
  await store.syncServer();

  store.deleteNote(id);
  assert.equal(note(), undefined);
  assert.match(renderAppHtml(store.getState()), /Deleted &quot;Call the beekeeper&quot;[\s\S]*data-action="undo"/);
  await refresh();
  await refresh();
  assert.equal(note(), undefined);
  store.undo();
  assert.equal(note().body, '- Call the beekeeper\nabout spring');
  await store.syncServer();
  store.deleteNote(empty);
  store.deleteNote(store.getState().items.find((item) => item.kind === 'reading').id);
  await store.syncServer();
  await close();

  const again = await launch(t, { dataDir, feeds: [FEED] });
  await again.store.init();
  assert.deepEqual(again.store.getState().items.map((item) => item.title).sort(), ['Call the beekeeper', 'One'], 'only notes can be deleted');
});

test('a note deleted in another tab does not come back with undo here', async (t) => {
  const { store, refresh, ask } = await launch(t, { feeds: [FEED], pages: { [FEED.url]: rss('Site', '<title>One</title>') } });
  await refresh();
  const id = store.createNote({ title: 'Shared', body: 'x' });
  await store.syncServer();
  store.toggleSave(store.getState().items.find((item) => item.kind === 'reading').id);
  await store.syncServer();
  await ask('/api/items/state', { deletedNotes: [id] });
  await store.syncServer();
  store.undo();
  assert.ok(!store.getState().items.some((item) => item.id === id));
});

test('typed text that is not saved is noticed', () => {
  const page = (values) => ({ querySelector: (selector) => (selector in values ? { value: values[selector] } : null) });
  const note = { id: 'n', kind: 'note', title: 'T', body: 'B' };
  const check = (values, selectedItem) => hasUnsavedText(page(values), { selectedItem });
  assert.equal(check({ '#note-edit-title': 'T', '#note-edit-body': 'B\n' }, note), false);
  assert.equal(check({ '#note-edit-title': 'T', '#note-edit-body': 'Bees' }, note), true);
  assert.equal(check({ '#note-composer-body': 'new' }, null), true);
  assert.equal(check({ '#note-composer-body': ' ' }, null), false);
});
