/**
 * "Save to Read later" state, Undo, adapter transmission and server persistence — synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { createServerAdapter, SERVER_API, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';
import { openFeedStore } from '../server/feed-store.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const makeMail = (id, extra = {}) => ({
  id,
  kind: 'mail',
  title: 'A newsletter',
  gist: 'A newsletter gist',
  body: 'A newsletter body',
  author: 'Sender',
  sourceLabel: 'Mail · Test',
  avatarInitials: 'SN',
  avatarTone: 'mail',
  timestampLabel: 'Just now',
  chips: [],
  status: 'active',
  saved: false,
  pinned: false,
  priority: 'normal',
  sortOrder: 1,
  publishedAt: Date.now(),
  userNote: '',
  ...extra,
});

const makeClientMail = (id, extra = {}) => ({
  id,
  kind: 'mail',
  title: 'A newsletter',
  gist: 'A newsletter gist',
  body: 'A newsletter body',
  author: 'Sender',
  sourceLabel: 'Mail · Test',
  avatarInitials: 'SN',
  avatarTone: 'mail',
  timestampLabel: 'Just now',
  chips: [],
  status: 'active',
  saved: false,
  pinned: false,
  read: false,
  userNote: '',
  ...extra,
});

test('toggleReadLater saves to and removes from Read later with the empty-string sentinel', async () => {
  const store = createStore(createDemoAdapter({ storage: null, seedItems: [makeMail('mail-n1')] }));
  await store.init();

  store.toggleReadLater('mail-n1');
  let item = store.getState().items.find((i) => i.id === 'mail-n1');
  assert.equal(item.saved, true);
  assert.equal(item.savedBucket, 'read-later');

  store.toggleReadLater('mail-n1');
  item = store.getState().items.find((i) => i.id === 'mail-n1');
  assert.equal(item.saved, false);
  assert.equal(item.savedBucket, '');
  assert.ok(Object.hasOwn(item, 'savedBucket'));
});

test('toggleReadLater returns early for non-mail items, unknown ids, and read-only mode', async () => {
  const store = createStore(createDemoAdapter({ storage: null, seedItems: [makeMail('mail-n1'), makeMail('read-1', { kind: 'reading' })] }));
  await store.init();
  store.toggleReadLater('read-1');
  assert.equal(store.getState().items.find((i) => i.id === 'read-1').saved, false);
  store.toggleReadLater('missing');
  assert.equal(store.getState().items.length, 2);

  const readOnlyStore = createStore({
    getInfo: () => ({ mode: 'demo', label: 'Demo', readOnly: true, capabilities: {} }),
    async load() { return { info: this.getInfo(), greeting: '', briefDateLabel: '', atAGlance: '', items: [makeMail('mail-n1')] }; },
    async saveItems() {},
    async reset() { return { info: this.getInfo(), greeting: '', briefDateLabel: '', atAGlance: '', items: [] }; },
  }, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await readOnlyStore.init();
  readOnlyStore.toggleReadLater('mail-n1');
  assert.equal(readOnlyStore.getState().items.find((i) => i.id === 'mail-n1').saved, false);
});

test('Undo restores the previous saved and savedBucket', async () => {
  const store = createStore(createDemoAdapter({ storage: null, seedItems: [makeMail('mail-n1')] }));
  await store.init();
  store.toggleReadLater('mail-n1');
  assert.equal(store.getState().items.find((i) => i.id === 'mail-n1').savedBucket, 'read-later');
  store.undo();
  const item = store.getState().items.find((i) => i.id === 'mail-n1');
  assert.equal(item.saved, false);
  assert.equal(item.savedBucket, undefined);
});

test('clearing Read later transmits savedBucket "" and never undefined or null', async () => {
  const sent = [];
  const snapshot = { format: SERVER_SNAPSHOT_FORMAT, revision: 'r1', greeting: '', briefDateLabel: '', atAGlance: '', refreshing: false, items: [makeClientMail('mail-n1')] };
  const fetchFn = async (url, options = {}) => {
    sent.push({ url, options });
    if (url === SERVER_API.items) return { ok: true, status: 200, json: async () => snapshot };
    if (url === SERVER_API.state) return { ok: true, status: 200, json: async () => ({ ok: true }) };
    return { ok: false, status: 404, json: async () => ({ message: 'not found' }) };
  };
  const adapter = createServerAdapter({ token: 'x', fetchFn });
  await adapter.load();

  const saved = { ...makeClientMail('mail-n1'), saved: true, savedBucket: 'read-later' };
  await adapter.saveItems([saved]);
  await adapter.saveItems([{ ...saved, saved: false, savedBucket: '' }]);

  const bodies = sent.filter(({ url }) => url === SERVER_API.state).map(({ options }) => JSON.parse(options.body));
  assert.ok(bodies.length >= 2);
  const change = bodies.at(-1).changes.find((c) => c.id === 'mail-n1');
  assert.equal(change.saved, false);
  assert.equal(change.savedBucket, '');
  assert.ok(!JSON.stringify(bodies).includes('undefined'));
  assert.ok(!JSON.stringify(bodies).includes('null'));
});

test('the server persists the read-later bucket, clears it, and rejects null', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir });
  await store.upsertItems('mail:test', [{ externalId: 'n1', kind: 'mail', title: 'A newsletter', author: 'Sender', excerpt: '…', body: '…', publishedAt: Date.now(), sender: 'a@example.test', folder: 'INBOX', thread: [] }]);
  const [{ id }] = store.listAll((i) => (i.kind === 'mail' ? 'mail' : null));
  assert.ok(id);

  await store.applyChanges({ changes: [{ id, saved: true, savedBucket: 'read-later' }] });
  await store.flush();
  await store.close();

  let reopened = await openFeedStore({ dataDir });
  assert.equal(reopened.getItem(id).state.saved, true);
  assert.equal(reopened.getItem(id).state.savedBucket, 'read-later');

  await reopened.applyChanges({ changes: [{ id, saved: false, savedBucket: '' }] });
  await reopened.flush();
  await reopened.close();

  reopened = await openFeedStore({ dataDir });
  assert.equal(reopened.getItem(id).state.saved, false);
  assert.equal(reopened.getItem(id).state.savedBucket, undefined);
  await assert.rejects(() => reopened.applyChanges({ changes: [{ id, savedBucket: null }] }), { code: 'invalid_change' });
  await reopened.close();
});
