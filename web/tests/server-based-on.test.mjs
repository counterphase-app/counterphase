import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { exportData } from '../server/commands/export.mjs';
import { EVENTS } from '../server/contract.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createServerAdapter } from '../src/adapter/serverAdapter.js';

const T0 = Date.UTC(2026, 11, 13, 12);
const post = (n) => ({ externalId: `p${n}`, kind: 'social', sourceLabel: 'Invented', title: `Post ${n}`, body: `Text ${n}`, publishedAt: T0 - n });
const note = (n, extra = {}) => ({ id: `note-local-${n}`, title: `Note ${n}`, body: `Words ${n}`, status: 'active', ...extra });

async function setUp(t) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-basis-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const open = async () => {
    const store = await openFeedStore({ dataDir, now: () => T0 });
    t.after(() => store.close());
    return store;
  };
  const store = await open();
  await store.upsertItems('social:one', [post(1), post(2)]);
  await store.upsertItems('social:two', [post(3)]);
  const ids = Object.fromEntries(store.listItems([]).map(({ title, id }) => [title.slice(-1), id]));
  return { dataDir, open, store, ids };
}
const rowsIn = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('SELECT type, id, item FROM based_on ORDER BY type, id, item').all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};

test('based on: notes, judgements and conversations are found from each of their items, also after a restart', async (t) => {
  const { open, store, ids } = await setUp(t);
  await store.applyChanges({ notes: [note(1, { basedOn: [ids[1], ids[3], ids[1]] }), note(2)] });
  store.setBasis('judgement', '1', [ids[1], ids[2]]);
  store.setBasis('conversation', 'talk-1', [ids[1], 'note-local-1']);
  const made = [{ type: 'conversation', id: 'talk-1' }, { type: 'judgement', id: '1' }, { type: 'note', id: 'note-local-1' }];
  assert.deepEqual(store.findBasedOn(ids[1]), made);
  assert.deepEqual(store.findBasedOn('note-local-1'), [made[0]]);
  assert.deepEqual(store.findBasedOn('nothing'), []);
  // Writing in the note does not change what it was made from.
  await store.applyChanges({ notes: [{ ...note(1), body: 'More words' }] });
  await store.close();
  const again = await open();
  assert.deepEqual(again.findBasedOn(ids[1]), made);

  for (const basedOn of ['x', [1], ['../x'], Array.from({ length: 501 }, () => ids[1])]) {
    await assert.rejects(again.applyChanges({ notes: [note(3, { basedOn })] }), { code: 'invalid_change' });
  }
  assert.throws(() => again.setBasis('other', 'x', [ids[1]]), { code: 'invalid_change' });
  again.cleanBasis('judgement', (id) => id !== '1');
  assert.deepEqual(again.findBasedOn(ids[2]), []);
  again.setBasis('conversation', 'talk-1', []);
  assert.deepEqual(again.findBasedOn('note-local-1'), []);
});

test('based on: deleting finds what was made from it, keeps that, and leaves no trace of the link in any copy', async (t) => {
  const { dataDir, store, ids } = await setUp(t);
  await store.applyChanges({ notes: [note(1, { basedOn: [ids[1], ids[2], ids[3]] }), note(2, { basedOn: ['note-local-1'] })] });
  store.setBasis('conversation', 'talk-1', [ids[2]]);
  await store.maintain();
  const copy = path.join(dataDir, 'backups', '1-before-2', 'counterphase.db');
  await fs.mkdir(path.dirname(copy), { recursive: true });
  await fs.copyFile(path.join(dataDir, 'counterphase.backup.db'), copy);

  const events = [];
  store.events.on(EVENTS.sourceRemoved, (detail) => events.push(detail));
  const { basedOn } = await store.removeSource('social:one');
  assert.deepEqual(basedOn.map(({ id }) => id).sort(), ['note-local-1', 'talk-1']);
  assert.deepEqual(events[0].basedOn, basedOn);
  assert.ok(store.listItems([]).some(({ id }) => id === 'note-local-1'), 'there is no rule yet that takes it away');
  const files = [path.join(dataDir, 'counterphase.db'), path.join(dataDir, 'counterphase.backup.db'), copy];
  const left = [{ type: 'note', id: 'note-local-1', item: ids[3] }, { type: 'note', id: 'note-local-2', item: 'note-local-1' }];
  for (const file of files) assert.deepEqual(rowsIn(file), left, path.relative(dataDir, file));

  assert.deepEqual((await store.applyChanges({ deletedNotes: ['note-local-1'] })).basedOn, [{ type: 'note', id: 'note-local-2' }]);
  // For 30 days it can be brought back, see server-keep-changes.test.mjs.
  await store.forgetChange(store.listChanges()[0].n);
  for (const file of files) assert.deepEqual(rowsIn(file), [], path.relative(dataDir, file));
});

test('based on: a note that is restored in the browser knows its items again, and an export has them', async (t) => {
  const { dataDir, store, ids } = await setUp(t);
  await store.applyChanges({ notes: [note(1, { basedOn: [ids[1]] })] });
  const adapter = createServerAdapter({
    token: 'x',
    fetchFn: async (url, { method, body }) => {
      if (method === 'POST') return Response.json({ ok: true, ...(await store.applyChanges(JSON.parse(body))) });
      return Response.json({ format: 'counterphase-server-snapshot-1', revision: store.getRevision(), items: store.listItems([]) });
    },
  });
  const { items } = await adapter.load();
  await adapter.saveItems(items.filter(({ kind }) => kind !== 'note'));
  assert.deepEqual(store.findBasedOn(ids[1]), []);
  await adapter.saveItems(items);
  assert.deepEqual(store.findBasedOn(ids[1]), [{ type: 'note', id: 'note-local-1' }]);
  const folder = path.join(dataDir, 'out');
  await exportData({ dataDir, folder });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder, 'counterphase.json'), 'utf8')).basedOn, [{ type: 'note', id: 'note-local-1', item: ids[1] }]);
});

test('based on: data from before this table is complete, can be exported first, and keeps its version', async (t) => {
  const { dataDir, open, store, ids } = await setUp(t);
  await store.applyChanges({ notes: [note(1)], changes: [{ id: ids[2], saved: true, userNote: 'Mine' }] });
  const before = store.listItems([]);
  await store.close();
  const file = path.join(dataDir, 'counterphase.db');
  const db = new DatabaseSync(file);
  db.exec('DROP TABLE based_on');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  db.close();
  await exportData({ dataDir, folder: path.join(dataDir, 'out') });
  const again = await open();
  assert.deepEqual(again.listItems([]), before);
  again.setBasis('conversation', 'talk-1', [ids[1]]);
  const after = new DatabaseSync(file, { readOnly: true });
  assert.equal(after.prepare('PRAGMA user_version').get().user_version, version);
  after.close();
});
