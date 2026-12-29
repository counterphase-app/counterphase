/** How long each kind stays. The clock is moved, never the computer's. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { cleanUpTime } from '../server/modules/keep/limits.mjs';
import { article, CAST, DAY, episode, FEED, letter, openKeep, T0 } from './server-keep-helpers.mjs';

test('an unread article stays a week in the list and ten days on disk, and does not come back', async (t) => {
  const app = await openKeep(t);
  const entries = [article('one', T0), article('two', null)];
  await app.feed(entries);
  assert.deepEqual(app.titles(), ['one', 'two']);
  const { id } = app.find('one');

  await app.live(1);
  await app.live(5);
  await app.feed(entries);
  assert.deepEqual(app.titles(), ['one', 'two'], 'after six days');
  await app.live(2);
  assert.deepEqual(app.titles(), []);
  assert.ok(app.store.getItem(id), 'three more days on disk');
  await app.live(3);
  assert.equal(app.store.getItem(id), null);
  await app.feed(entries);
  assert.deepEqual(app.titles(), [], 'also the one without a date');
  await app.restart();
  await app.feed(entries);
  assert.deepEqual(app.titles(), []);
});

test('a longer time brings back what is still there, and fetches the rest again', async (t) => {
  const app = await openKeep(t);
  const entries = [article('old', T0 - 6 * DAY), article('new', T0)];
  await app.feed(entries);
  await app.store.recordFetch(FEED.url, null, { etag: '"1"', lastModified: 'then', nextAttemptAt: T0 + DAY });
  await app.live(4);
  assert.deepEqual(app.titles(), ['new']);
  await app.live(1);
  assert.equal(app.store.getItem(app.find('new').id).id, app.find('new').id);

  app.store.setLimits({ feedDays: 30 });
  const { etag, lastModified, nextAttemptAt } = app.store.getFeedStatus(FEED.url);
  assert.deepEqual([etag, lastModified, nextAttemptAt], [undefined, undefined, 0]);
  await app.feed(entries);
  assert.deepEqual(app.titles(), ['new', 'old']);
  app.store.setLimits({ feedDays: 2 });
  assert.deepEqual(app.titles(), []);
  await app.restart();
  assert.deepEqual(app.store.getLimits(), { mailDays: 7, feedDays: 2 });
});

test('what the person made stays for years: saved, pinned, later, remarks, and what a note or highlight is about', async (t) => {
  const app = await openKeep(t);
  const names = ['saved', 'pinned', 'later', 'remark', 'noted', 'highlighted', 'plain'];
  await app.feed(names.map((name) => article(name, T0)));
  const id = (name) => app.find(name).id;
  const ids = Object.fromEntries(names.map((name) => [name, id(name)]));
  await app.change(ids.saved, { saved: true });
  await app.change(ids.pinned, { pinned: true });
  await app.change(ids.later, { status: 'later' });
  await app.change(ids.remark, { userNote: 'Mine' });
  await app.store.applyChanges({ notes: [{ id: 'note-local-1', title: 'Note', body: 'Text', status: 'active', basedOn: [ids.noted] }] });
  app.store.setBasis('highlight', 'highlight-1', [ids.highlighted]);
  await app.live(800);
  await app.restart();
  assert.deepEqual(app.titles(), ['Note', 'later', 'pinned', 'remark', 'saved']);
  for (const name of names.slice(0, -1)) assert.equal(app.store.getItem(ids[name]).body, `The long text of ${name}.`, name);
  assert.equal(app.store.getItem(ids.plain), null);

  // Without the note it is an old article like the others.
  await app.store.applyChanges({ deletedNotes: ['note-local-1'] });
  await app.live(40);
  assert.equal(app.store.getItem(ids.noted), null);
});

test('mail leaves the lists when it was read, and is never deleted by age', async (t) => {
  const app = await openKeep(t);
  await app.mail([letter('read', T0), letter('done', T0), letter('unread', T0)]);
  const ids = ['read', 'done', 'unread'].map((name) => app.find(name).id);
  await app.change(ids[0], { read: true });
  await app.change(ids[1], { status: 'done' });
  await app.live(7);
  assert.equal(app.titles().length, 3);
  await app.live(1);
  await app.mail([letter('read', T0), letter('done', T0), letter('unread', T0)], { complete: true });
  assert.deepEqual(app.titles(), ['unread']);
  assert.ok(ids.every((id) => app.store.getItem(id)));
  assert.deepEqual(app.store.search('letter').length, 3);
  app.store.setLimits({ mailDays: 30 });
  assert.equal(app.titles().length, 3);
});

test('the newest ten episodes stay, and one that the person has not finished', async (t) => {
  const app = await openKeep(t);
  const entries = Array.from({ length: 14 }, (_, n) => episode(`e${n}`, T0 - (n < 3 ? n : 2 + n / 100) * DAY));
  await app.feed(entries, CAST);
  const last = app.find('e13').id;
  app.store.noteUse(last, 'played', { positionSec: 300 });
  await app.live(60);
  assert.deepEqual(app.titles(), [...Array.from({ length: 10 }, (_, n) => `e${n}`), 'e13'].sort());
  app.store.noteUse(last, 'played', { positionSec: 980 });
  await app.live(1);
  assert.equal(app.titles().length, 10);
  // A show that publishes once a year is not empty for a new subscriber.
  await app.feed([...entries, episode('ancient', T0 - 900 * DAY)], CAST);
  assert.equal(app.titles().length, 10);
});

test('after a month away the best of what was missed waits for the person', async (t) => {
  const app = await openKeep(t);
  app.store.welcome();
  const scores = { a: 95, b: 90, c: 85, d: 40 };
  for (let day = 1; day <= 30; day += 1) {
    app.clock.at += DAY;
    await app.store.maintain();
    if (day === 5) {
      await app.feed(Object.keys(scores).map((name) => article(name, app.clock.at)));
      app.store.saveRecords({ ai_results: Object.fromEntries(Object.entries(scores).map(([name, score]) => [app.find(name).id, { score, summary: 'Short.' }])) });
    }
  }
  assert.deepEqual(app.titles(), []);
  app.store.welcome();
  assert.deepEqual(app.titles(), ['a', 'b'], 'two from one source');
  await app.live(6);
  assert.deepEqual(app.titles(), ['a', 'b']);
  app.store.welcome();
  await app.live(2);
  assert.deepEqual(app.titles(), []);
});

test('a computer that was off for a month deletes nothing at once, and nor does a wrong clock', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('one', T0)]);
  const { id } = app.find('one');
  await app.store.maintain();
  app.clock.at = T0 + 30 * DAY;
  await app.restart();
  await app.store.maintain();
  assert.deepEqual(app.titles(), []);
  assert.ok(app.store.getItem(id), 'on the day it is switched on');

  app.clock.at = T0 + 400 * DAY;
  await app.store.maintain();
  app.clock.at = T0 + 1000;
  await app.store.maintain();
  assert.deepEqual(app.titles(), ['one'], 'the clock was wrong, and is right again');
  await app.live(12);
  assert.equal(app.store.getItem(id), null);
});

test('the time for cleaning up', () => {
  const start = cleanUpTime(null, T0).saved;
  const gap = cleanUpTime(start, T0 + 30 * DAY);
  assert.equal(gap.time, T0);
  const later = cleanUpTime(gap.saved, T0 + 30 * DAY + 3_600_000);
  assert.equal(later.time, T0);
  assert.equal(cleanUpTime(later.saved, T0 + 31 * DAY + 1).time, T0 + 31 * DAY + 1);
});
