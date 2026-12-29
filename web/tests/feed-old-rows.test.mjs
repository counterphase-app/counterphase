/** Old items never lead the Feed while newer ones exist. Invented sources only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { decideFeed, isTopPlace } from '../src/shared/feed-decision.js';

const DAY = 86_400_000;
const NOW = Date.now();
let made = 0;
const story = (sourceLabel, daysOld, more = {}) => ({
  id: `old-rows-${++made}`, kind: 'reading', status: 'active', sourceLabel, title: `${sourceLabel}, ${daysOld} days old`,
  publishedAt: NOW - daysOld * DAY, ...more,
});
const rated = (score) => ({ sortState: 'model', score, why: 'An invented reason.' });
const waiting = { sortState: 'provisional' };
const top = (items, decisions) => items.filter((item) => isTopPlace(decisions.get(item.id)))
  .sort((a, b) => decisions.get(a.id).rank - decisions.get(b.id).rank);

test('a strong rating does not keep a three-month-old item on top of newer ones', () => {
  const sources = ['Invented Courier', 'Harbour Notes', 'The Sample Review'];
  const old = sources.map((source, n) => story(source, 92 - n, rated(95)));
  const recent = sources.map((source, n) => story(source, n, rated(65)));
  const items = [...old, ...recent];
  const decisions = decideFeed(items);
  assert.deepEqual(top(items, decisions).map((item) => item.id).sort(), recent.map((item) => item.id).sort());
  for (const item of old) assert.deepEqual([decisions.get(item.id).place, decisions.get(item.id).outside], ['lower', true]);
  assert.ok(old.every((item) => decisions.get(item.id).rank > Math.max(...recent.map((r) => decisions.get(r.id).rank))), 'and they come after');
});

test('before sorting, a source’s row is its newest item not done, read or not, never an older one', () => {
  const done = story('Invented Courier', 0, { ...waiting, status: 'done' });
  const read = story('Invented Courier', 1, { ...waiting, read: true });
  const older = story('Invented Courier', 6, waiting);
  const unread = story('Harbour Notes', 3, waiting);
  const items = [done, read, older, unread];
  const decisions = decideFeed(items);
  assert.deepEqual(top(items, decisions).map((item) => item.id), [read.id, unread.id], 'newest source first');
  assert.equal(decisions.get(older.id).place, 'waiting');
});

test('the person’s own choice stays however old, and a quiet list is judged against its own newest', () => {
  const pinned = story('Invented Courier', 200, { ...rated(10), pinned: true });
  const fresh = story('Harbour Notes', 0, rated(60));
  assert.equal(decideFeed([pinned, fresh]).get(pinned.id).place, 'lead');

  // Nothing new for a month: the latest there is still leads.
  const quiet = [story('Invented Courier', 40, rated(90)), story('Harbour Notes', 45, rated(70))];
  const decisions = decideFeed(quiet);
  assert.ok(quiet.every((item) => isTopPlace(decisions.get(item.id))));

  // A private or done item, or one dated ahead, does not age the rest.
  const ahead = story('Harbour Notes', -60, rated(70));
  const usual = story('Invented Courier', 5, rated(90));
  assert.ok(isTopPlace(decideFeed([ahead, usual]).get(usual.id)));
  const hidden = story('Harbour Notes', 0, { ...rated(70), private: true });
  assert.ok(isTopPlace(decideFeed([hidden, quiet[0]]).get(quiet[0].id)));
});
