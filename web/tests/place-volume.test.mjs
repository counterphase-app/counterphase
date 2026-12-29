import assert from 'node:assert/strict';
import test from 'node:test';

import { priorityTiers } from '../src/places/feed/priority-tiers.js';
import { groupMail, visibleMail } from '../src/places/mail/list.js';
import { itemsOf } from '../server/modules/mail/sync.mjs';
import { FEEDS, letter, openKeep, T0 } from './server-keep-helpers.mjs';

test('five thousand active items in each place survive cleanup and remain reachable in both orders', async (t) => {
  const app = await openKeep(t);
  const size = 5000;
  const feed = Array.from({ length: size }, (_, index) => ({
    externalId: 'post-' + index,
    kind: 'social',
    title: 'Public post ' + index,
    body: 'Placeholder for the volume fixture.',
    publishedAt: T0 - index,
  }));
  const mail = Array.from({ length: size }, (_, index) => letter('inbox-' + index, T0 - size - index));
  await app.store.upsertItems('social:volume', feed);
  await app.mail(mail);
  await app.store.maintain();
  await app.restart();

  const snapshot = app.doors.person.listItems(FEEDS);
  const actualFeed = snapshot.filter(({ module }) => module === 'social');
  const actualMail = snapshot.filter(({ module }) => module === 'mail');
  const sameTitles = (actual, expected) => assert.deepEqual(new Set(actual.map(({ title }) => title)), new Set(expected.map(({ title }) => title)));
  sameTitles(actualFeed, feed); // Newest reorders the full set of rows.
  const tiers = priorityTiers(actualFeed, [], { sortingOff: true });
  sameTitles([...tiers.first.map(({ item }) => item), ...tiers.knowing, ...tiers.lower, ...tiers.unsorted], feed);

  const items = actualMail.map(item => ({ ...item, mail: { box: 'inbox', thread: [item.id], group: 'keep' } }));
  const state = { items, query: '', section: 'mail', statusFilter: 'active', mail: { isOn: true } };
  const priority = groupMail(state, visibleMail(state, T0), T0);
  sameTitles(priority.flatMap(({ items }) => items), mail);
  const newest = { ...state, mail: { ...state.mail, inboxLook: 'newest', lists: { 'box=inbox': { items: [...items].reverse() } } } };
  const newestRows = visibleMail(newest, T0);
  sameTitles(newestRows, mail);
  assert.equal(newestRows[0].id, items.at(-1).id);
});

test('inbox projection supplies all recent messages up to the per-place budget', async (t) => {
  const { store: { mail } } = await openKeep(t);
  const source = 'mail:volume';
  const from = { name: 'Friend', address: 'friend@example.org' };
  const rows = Array.from({ length: 5000 }, (_, n) => ({
    uid: n + 1, id: 'local-' + n, at: T0 - n, isSeen: false, isAnswered: false, thread: ['thread-' + n],
    data: { externalId: 'local-' + n, title: 'Message ' + n, author: from.name, from, to: [], cc: [], excerpt: '', text: '', messageId: `<${n}@example.org>`, files: [] },
  }));
  mail.saveFolders(source, [{ path: 'INBOX', name: 'Inbox', role: 'inbox' }]);
  mail.add(source, 'INBOX', rows);
  const entries = itemsOf(mail, source, 'Volume fixture', T0);
  assert.equal(entries.length, 5000);
  assert.equal(entries.at(-1).externalId, rows.at(-1).id);
});
