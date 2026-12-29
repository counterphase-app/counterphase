// Fix 2: mail_made loads on demand through a bounded LRU cache, tidyMade() runs in SQL without loading mail_messages,
// and forgetMade() streams without allocating a full-table Map while preserving privacy semantics.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';

function makeMail(uid, id, subject) {
  return {
    uid,
    id,
    at: 1_700_000_000_000 + uid * 1000,
    isSeen: false,
    isAnswered: false,
    thread: [`t-${uid}`],
    data: {
      externalId: `ext-${uid}`,
      title: subject,
      author: 'Clara <clara@northbank.example>',
      from: { name: 'Clara', address: 'clara@northbank.example' },
      to: [{ name: 'Alex', address: 'alex@user.example' }],
      cc: [],
      excerpt: subject,
      text: subject,
      messageId: `<m-${uid}@mail.example>`,
      files: [],
    },
  };
}

test('madeOf loads on demand, overlays pending writes, tidyMade runs in SQL without loading light, and forgetMade streams accurately', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-made-ondemand-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const source = 'mail:ccc111222333';

  {
    const store = await openFeedStore({ dataDir });
    const { mail } = store;
    mail.saveFolders(source, [{ path: 'INBOX', name: 'Inbox', role: 'inbox' }]);
    mail.add(source, 'INBOX', [
      makeMail(1, 'src-000000000000000000000101', 'Alpha'),
      makeMail(2, 'src-000000000000000000000102', 'Beta'),
      makeMail(3, 'src-000000000000000000000103', 'Gamma'),
    ]);
    mail.keepMade('src-000000000000000000000101', 'sort', { group: 'action', line: 'Reply soon' }, { at: 100, from: [] });
    mail.keepMade('src-000000000000000000000102', 'sort', { group: 'news', line: 'Derived from Alpha' }, { at: 101, from: ['src-000000000000000000000101'] });
    mail.keepMade('src-000000000000000000000103', 'sort', { group: 'updates', line: 'Orphan soon' }, { at: 102, from: [] });
    mail.keepMade('src-000000000000000000000103', 'summary', { text: 'Summary for Gamma' }, { at: 103, from: [] });
    mail.flushMade();
    // Drop mail 3 so its mail_made rows become orphans.
    mail.drop(source, 'INBOX', [3]);
    await store.close();
  }

  // Reopen cleanly: tidyMade must delete orphans in SQL WITHOUT triggering table.all() / lightSorts!
  const store = await openFeedStore({ dataDir });
  t.after(() => store.close());
  const { mail } = store;
  assert.equal(mail.sortCounts().lightSorts, 0);
  mail.tidyMade();
  assert.equal(mail.sortCounts().lightSorts, 0, 'tidyMade runs in SQL without loading mail_messages into memory');
  assert.deepEqual(mail.madeOf('src-000000000000000000000103'), {}, 'orphan mail_made rows removed');
  assert.equal(mail.madeOf('src-000000000000000000000101').sort.group, 'action');
  assert.equal(mail.madeOf('src-000000000000000000000102').sort.group, 'news');

  // Pending write overlays cleanly before flush, and forgetMade removes both direct and derived rows while keeping place!
  mail.keepMade('src-000000000000000000000102', 'summary', { text: 'Pending summary' }, { at: 104, from: ['src-000000000000000000000101'] });
  assert.equal(mail.madeOf('src-000000000000000000000102').summary.text, 'Pending summary');

  const removed = mail.forgetMade((id) => id === 'src-000000000000000000000101', { at: 200, keepsPlace: true });
  assert.equal(removed, 3, 'removed direct sort + derived sort + derived pending summary');
  assert.equal(mail.madeOf('src-000000000000000000000101').sort, undefined);
  assert.equal(mail.madeOf('src-000000000000000000000101').place.group, 'action', 'sort group preserved as place');
  assert.equal(mail.madeOf('src-000000000000000000000102').sort, undefined, 'derived sort removed');
  assert.equal(mail.madeOf('src-000000000000000000000102').summary, undefined, 'derived pending summary removed');
  assert.equal(mail.madeOf('src-000000000000000000000102').place.group, 'news', 'derived sort group preserved as place');
  assert.equal(mail.sortCounts().lightSorts, 0, 'forgetMade never loads mail_messages');

  // Indexed forgetMade({ ids }) removes target and cross-referencing rows via the v5 partial index without scanning.
  mail.keepMade('src-000000000000000000000101', 'sort', { group: 'reply', line: 'Direct' }, { at: 300, from: [] });
  mail.keepMade('src-000000000000000000000102', 'summary', { text: 'References direct' }, { at: 300, from: ['src-000000000000000000000101'] });
  mail.flushMade();
  const closedSet = new Set(['src-000000000000000000000101']);
  assert.equal(mail.forgetMade((id) => closedSet.has(id), { at: 400, ids: closedSet }), 2);
  assert.equal(mail.madeOf('src-000000000000000000000101').sort, undefined);
  assert.equal(mail.madeOf('src-000000000000000000000101').place?.group, 'reply');
  assert.equal(mail.madeOf('src-000000000000000000000102').summary, undefined);
  assert.deepEqual(mail.answeredInboxIds(['src-000000000000000000000101']), []);
  assert.equal(mail.sortCounts().lightSorts, 0, 'indexed forgetMade and scoped answeredInboxIds never load mail_messages');

  // Single-row readRecord uses indexed SQLite lookup without caching whole feature tables.
  store.saveRecords({ ai_state: { settings: { mode: 'background' }, extra: { large: true } } });
  assert.deepEqual(store.readRecord('ai_state', 'settings'), { mode: 'background' });
  assert.equal(store.readRecord('ai_state', 'missing'), undefined);
});
