import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';

function mailData({ id, subject, from, to = [{ name: 'Alex', address: 'alex@user.example' }] }) {
  return {
    externalId: `ext-${id}`,
    title: subject,
    author: `${from.name} <${from.address}>`,
    from,
    to,
    cc: [],
    excerpt: `Excerpt for ${subject}`,
    text: `Body for ${subject}`,
    files: [],
    messageId: `<${id}@mail.example>`,
  };
}

test('SQL-backed targeted mail lookups, paging, tracking, and answered IDs match table.all() without ever loading it', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-mail-targeted-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const now = 1_750_000_000_000;
  const DAY = 86_400_000;

  let store = await openFeedStore({ dataDir, now: () => now });
  const source = 'mail:ccc111222333';
  store.mail.saveFolders(source, [
    { path: 'INBOX', name: 'Inbox', role: 'inbox' },
    { path: 'Archive', name: 'Archive', role: 'archive' },
    { path: 'Sent', name: 'Sent', role: 'sent' },
    { path: 'Trash', name: 'Trash', role: 'bin' },
  ]);
  store.mail.add(source, 'INBOX', [
    {
      uid: 1, id: 'src-inbox-thread-1', at: now - 5 * DAY, isSeen: true, isAnswered: false, thread: ['th-a'],
      data: mailData({ id: 'i1', subject: 'Thread A root', from: { name: 'Clara', address: 'clara@north.example' } }),
    },
    {
      uid: 2, id: 'src-inbox-thread-2', at: now - 2 * DAY, isSeen: false, isAnswered: false, thread: ['th-a', 'th-b'],
      data: mailData({ id: 'i2', subject: 'Re: Thread A', from: { name: 'Clara', address: 'clara@north.example' } }),
    },
    {
      uid: 3, id: 'src-inbox-flagged', at: now - 1 * DAY, isSeen: true, isAnswered: true, thread: ['th-flag'],
      data: mailData({ id: 'i3', subject: 'Flagged answered', from: { name: 'Mina', address: 'mina@south.example' } }),
    },
    {
      uid: 4, id: 'src-inbox-old', at: now - 60 * DAY, isSeen: true, isAnswered: false, thread: ['th-old'],
      data: mailData({ id: 'i4', subject: 'Old inbox mail', from: { name: 'Sam', address: 'sam@west.example' } }),
    },
  ]);
  store.mail.add(source, 'Sent', [
    {
      uid: 10, id: 'src-sent-reply', at: now - 1 * DAY, isSeen: true, isAnswered: false, thread: ['th-b'],
      data: mailData({ id: 's1', subject: 'Re: Thread A', from: { name: 'Alex', address: 'alex@user.example' }, to: [{ name: 'Clara', address: 'clara@north.example' }] }),
    },
  ]);
  store.mail.add(source, 'Archive', [
    {
      uid: 20, id: 'src-arch-recent', at: now - 3 * DAY, isSeen: true, isAnswered: false, thread: ['th-arch-1'],
      data: mailData({ id: 'a1', subject: 'Parcel shipped', from: { name: 'Carrier', address: 'ship@parcel.example' } }),
    },
    {
      uid: 21, id: 'src-arch-old', at: now - 90 * DAY, isSeen: true, isAnswered: false, thread: ['th-arch-2'],
      data: mailData({ id: 'a2', subject: 'Old receipt', from: { name: 'Shop', address: 'shop@old.example' } }),
    },
  ]);
  store.mail.keepMade('src-inbox-thread-2', 'sort', { group: 'good', lane: 'recent', rank: 40 }, { at: now - 1000, from: [] });
  store.mail.flushMade();
  await store.close();

  // Reopen cleanly so `table.all()` has never been called.
  store = await openFeedStore({ dataDir, now: () => now });
  t.after(() => store.close());
  const { mail } = store;

  assert.equal(mail.count(), 7);
  // Multi-hop thread resolution: src-inbox-thread-1 (th-a) <-> src-inbox-thread-2 (th-a, th-b) <-> src-sent-reply (th-b).
  const row1 = mail.lightById('src-inbox-thread-1')?.[0];
  const row2 = mail.lightById('src-inbox-thread-2')?.[0];
  assert.ok(row1 && row2);
  assert.equal(row1.conversation, 'src-inbox-thread-1');
  assert.equal(row2.conversation, 'src-inbox-thread-1');
  const conv = mail.conversationOf(row2);
  assert.deepEqual(conv.map((r) => r.id), ['src-sent-reply', 'src-inbox-thread-2', 'src-inbox-thread-1']);

  assert.deepEqual([...mail.inboxSources()], [source]);
  assert.deepEqual([...mail.sortedSources()], [source]);
  assert.deepEqual(mail.inboxHeadsSince(now - 14 * DAY).map((r) => r.id), ['src-inbox-flagged', 'src-inbox-thread-2']);
  assert.equal(mail.madeTodayCount(now - DAY, (s) => Boolean(s && !s.isFailed && s.by !== 'local')), 1);

  const trackingRows = mail.recentForTracking(now - 30 * DAY, 200);
  assert.ok(trackingRows.some((r) => r.id === 'src-arch-recent'));
  assert.ok(!trackingRows.some((r) => r.id === 'src-arch-old'));

  const answered = new Set(mail.answeredInboxIds());
  assert.ok(answered.has('src-inbox-flagged'));
  assert.ok(answered.has('src-inbox-thread-2'));
  assert.ok(!answered.has('src-inbox-old'));

  const page1 = mail.folderPage({ box: 'archive', limit: 1 });
  assert.deepEqual(page1.slice.map((e) => e.id), ['src-arch-recent']);
  assert.equal(page1.hasMore, true);
  const page2 = mail.folderPage({ box: 'archive', cursor: { at: page1.slice[0].at, id: page1.slice[0].id }, limit: 1 });
  assert.deepEqual(page2.slice.map((e) => e.id), ['src-arch-old']);
  assert.equal(page2.hasMore, false);

  const counts = mail.folderCounts();
  assert.equal(counts.get(`${source}\0INBOX`), 4);
  assert.equal(counts.get(`${source}\0Archive`), 2);

  // Every single operation above must have kept `lightSorts === 0` (zero full-table loads!).
  assert.equal(mail.sortCounts().lightSorts, 0, 'targeted queries and paging must never call table.all()');

  // Pending move overlay still works without loading `table.all()`.
  mail.changes.add([{
    source, at: now, kind: 'archive', title: 'Flagged answered', count: 1, account: 'Home',
    from: { path: 'INBOX', name: 'Inbox', role: 'inbox' },
    to: { path: 'Archive', name: 'Archive', role: 'archive' },
    mails: [{ n: mail.lightById('src-inbox-flagged')[0].n, id: 'src-inbox-flagged', at: now - 1 * DAY, externalId: 'ext-i3', messageId: '<i3@mail.example>' }],
  }]);
  assert.equal(mail.lightById('src-inbox-flagged')?.[0]?.role, 'archive');
  assert.deepEqual(mail.inboxHeadsSince(now - 14 * DAY).map((r) => r.id), ['src-inbox-thread-2']);
  assert.equal(mail.folderCounts().get(`${source}\0INBOX`), 3);
  assert.equal(mail.folderCounts().get(`${source}\0Archive`), 3);
  assert.equal(mail.sortCounts().lightSorts, 0, 'pending archive move updates targeted views with zero full-table loads');
});
