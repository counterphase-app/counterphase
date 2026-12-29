import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';
import { createFinding } from '../server/modules/mail/finding.mjs';

function makeData(id, title, text) {
  return {
    externalId: `ext-${id}`,
    title,
    author: 'Clara <clara@harbour.example>',
    from: { name: 'Clara', address: 'clara@harbour.example' },
    to: [{ name: 'Alex', address: 'alex@user.example' }],
    cc: [],
    excerpt: text,
    text,
    files: [],
    messageId: `<${id}@harbour.example>`,
  };
}

test('search words lookup supports forms, prefixes, and typos on demand without loading table.all()', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-search-perf-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const now = 1_750_000_000_000;

  let store = await openFeedStore({ dataDir, now: () => now });
  const source = 'mail:ddd111222333';
  store.mail.saveFolders(source, [
    { path: 'INBOX', name: 'Inbox', role: 'inbox' },
    { path: 'Archive', name: 'Archive', role: 'archive' },
    { path: 'Trash', name: 'Trash', role: 'bin' },
  ]);
  store.mail.add(source, 'Archive', [
    { uid: 1, id: 'src-inv-1', at: now - 10_000, isSeen: true, isAnswered: false, thread: ['th-1'], data: makeData('1', 'Harbour invoices', 'Quarterly invoice for the dry dock.') },
    { uid: 2, id: 'src-brg-2', at: now - 20_000, isSeen: true, isAnswered: false, thread: ['th-2'], data: makeData('2', 'Stone bridges', 'Inspecting the old wooden bridge before winter.') },
  ]);
  store.mail.add(source, 'Trash', [
    { uid: 3, id: 'src-bin-3', at: now - 5_000, isSeen: true, isAnswered: false, thread: ['th-3'], data: makeData('3', 'Deleted invoice', 'Invoice in the bin should stay hidden.') },
  ]);
  await store.close();

  store = await openFeedStore({ dataDir, now: () => now });
  t.after(() => store.close());

  const finding = createFinding({
    table: store.mail,
    now: () => now,
    accounts: () => [{ source, label: 'Home' }],
    asItem: (row) => ({ id: row.id, title: row.data.title }),
    isMarked: () => false,
    withBox: async () => {},
    alone: async (_s, fn) => fn(),
  });

  const findable = finding.findable();
  findable.warm();
  assert.equal(findable.index.size, 3);
  assert.equal(store.mail.sortCounts().lightSorts, 0, 'findable() and warm() must not load table.all()');

  // Exact + morphological form ("invoice" matches "invoices" too), bin stays excluded.
  const exact = findable.index.lookup('invoice', false);
  assert.ok(exact.has('src-inv-1'));
  assert.ok(!exact.has('src-bin-3'));

  // Typo transposition ("invocie" -> "invoice", "brigde" -> "bridge").
  const typo1 = findable.index.lookup('invocie', false);
  assert.ok(typo1.has('src-inv-1'), 'transposition typo finds invoice');
  const typo2 = findable.index.lookup('brigde', false);
  assert.ok(typo2.has('src-brg-2'), 'transposition typo finds bridge');

  // Prefix search.
  const prefix = findable.index.lookup('harbou', true);
  assert.ok(prefix.has('src-inv-1'));

  // Read metadata and mail-tab find without calling table.all().
  const meta = findable.read('src-inv-1');
  assert.equal(meta.title, 'Harbour invoices');
  assert.equal(meta.place, 'Archive');
  const mailSearch = finding.find({ words: 'invoice', accounts: [source] });
  assert.deepEqual(mailSearch.items.map((i) => i.id), ['src-inv-1']);
  assert.equal(store.mail.sortCounts().lightSorts, 0, 'all search paths must keep lightSorts === 0');
});
