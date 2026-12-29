import assert from 'node:assert/strict';
import test from 'node:test';
import { priorityTiers, KNOWING_CAP, FIRST_CAP } from '../src/places/feed/priority-tiers.js';
import { isSortedConversation, isSortedItem } from '../src/shared/sorted.js';

const NOW = Date.UTC(2026, 11, 20, 12);
let seq = 0;
const story = (fields = {}) => ({
  id: `s${++seq}`, kind: 'reading', status: 'active', title: `Harbour report ${seq}`,
  publishedAt: NOW - seq * 60_000, sortedByAgentAt: NOW, ...fields,
});
const ids = (list) => list.map((entry) => (entry.item || entry).id);

test('only a model result, or an item that never goes to a model, counts as sorted', () => {
  assert.equal(isSortedItem(story()), true);
  assert.equal(isSortedItem(story({ sortedByAgentAt: undefined })), false);
  assert.equal(isSortedItem(story({ sortedByAgentAt: undefined, private: true })), true);
  assert.equal(isSortedConversation({ mail: { group: 'good' } }), true);
  assert.equal(isSortedConversation({ mail: { lane: 'recent' } }), true);
  assert.equal(isSortedConversation({ mail: {} }), false);
  assert.equal(isSortedConversation({ mail: { isAnswered: true } }), true);
  assert.equal(isSortedConversation({ private: true, mail: {} }), true);
});

test('without stated interests the model’s high verdicts reach the top (Test 6: the model judges from the first batch)', () => {
  const high = [1, 2, 3, 4].map(() => story({ priority: 'lifted' }));
  const normal = [1, 2].map(() => story());
  const { first, knowing, lower } = priorityTiers([...normal, ...high], ['Technology']);
  assert.deepEqual(ids(first), ids(high.slice(0, 3)));
  assert.deepEqual(ids(knowing), [...ids(high.slice(3)), ...ids(normal)]);
  assert.deepEqual(lower, []);
});

test('evidence for a stated interest comes first, ahead of equally high verdicts', () => {
  const lifted = [1, 2].map(() => story({ priority: 'lifted' }));
  const match = story({ priority: 'lifted', title: 'Wetlands restoration begins', priorityEvidence: { kind: 'interest', score: 70, why: 'Restoration of the wetlands begins.' } });
  const { first } = priorityTiers([...lifted, match], ['Wetlands']);
  assert.deepEqual(ids(first), [match.id, ...ids(lifted)]);
  assert.equal(first[0].importance.reason, 'Restoration of the wetlands begins.');
});

test('the person’s own picks lead, and an unsorted item never leads', () => {
  const pinned = story({ pinned: true, sortedByAgentAt: undefined });
  const unsortedHigh = story({ priority: 'lifted', sortedByAgentAt: undefined });
  const lifted = story({ priority: 'lifted' });
  const { first, knowing, unsorted } = priorityTiers([lifted, unsortedHigh, pinned], []);
  assert.deepEqual(ids(first), [pinned.id, lifted.id]);
  // With room on top it stands in as a provisional pick, never as a lead.
  assert.deepEqual(ids(knowing), [unsortedHigh.id]);
  assert.deepEqual(unsorted, []);
});

test('Worth knowing uses the Standard cap; other good choices wait under Show more, weak and put aside under Lower priority', () => {
  const normal = Array.from({ length: 30 }, () => story({ priority: 'lifted' }));
  const low = [story({ lowPriority: true }), story({ lowered: true, sortedByAgentAt: undefined })];
  const { first, knowing, more, lower, unsorted } = priorityTiers([...low, ...normal], ['Harbour']);
  assert.equal(first.length, FIRST_CAP);
  assert.equal(knowing.length, KNOWING_CAP);
  assert.deepEqual(ids(knowing), ids(normal.slice(FIRST_CAP, FIRST_CAP + KNOWING_CAP)));
  assert.deepEqual(ids(more), ids(normal.slice(FIRST_CAP + KNOWING_CAP)));
  assert.deepEqual(new Set(ids(lower)), new Set(ids(low)));
  assert.equal(unsorted.length, 0);
});

test('items without a model result wait apart, newest first; with nothing sorted the newest of each source stands in on top', () => {
  const older = story({ sortedByAgentAt: undefined, publishedAt: NOW - 3_600_000, sourceLabel: 'Harbour Post' });
  const newer = story({ sortedByAgentAt: undefined, publishedAt: NOW - 60_000, sourceLabel: 'Harbour Post' });
  const tiers = priorityTiers([older, newer], []);
  assert.deepEqual(ids(tiers.knowing), [newer.id]);
  assert.deepEqual(ids(tiers.unsorted), [older.id]);
  assert.deepEqual([tiers.first.length, tiers.lower.length], [0, 0]);
});

test('the server’s sortState decides: provisional, pending and skipped wait; model, rules and kept are sorted', async () => {
  const { feedSortPlace, mailSortPlace } = await import('../src/shared/sorted.js');
  for (const state of ['provisional', 'skipped']) {
    assert.equal(isSortedItem(story({ sortState: state })), false, state);
    assert.equal(feedSortPlace(story({ sortState: state })), 'unsorted', state);
  }
  // The field wins over the older sign: a model time without a current result is not sorted.
  assert.equal(isSortedItem(story({ sortState: 'provisional', sortedByAgentAt: NOW })), false);
  assert.equal(isSortedItem(story({ sortState: 'model', sortedByAgentAt: undefined })), true);
  assert.equal(feedSortPlace(story({ sortState: 'outside', sortedByAgentAt: undefined })), 'outside');
  assert.equal(isSortedItem(story({ sortState: 'outside', sortedByAgentAt: undefined })), true);
  for (const state of ['provisional', 'pending']) {
    assert.equal(isSortedConversation({ mail: { sortState: state, group: 'good' } }), false, state);
  }
  for (const state of ['model', 'rules', 'kept']) {
    assert.equal(mailSortPlace({ mail: { sortState: state } }), 'sorted', state);
  }
  assert.equal(mailSortPlace({ mail: { sortState: 'outside' } }), 'outside');
  assert.equal(mailSortPlace({ mail: { sortState: 'private' } }), 'private');
  assert.equal(isSortedConversation({ mail: { sortState: 'private' } }), true, 'private mail is never counted as unsorted');
});

test('items older than the window stay out of Not sorted yet and out of the top tiers', () => {
  const old = story({ sortState: 'outside', sortedByAgentAt: undefined, priority: 'lifted' });
  const waiting = story({ sortState: 'provisional', sortedByAgentAt: undefined });
  const sorted = story({ sortState: 'model', lowPriority: true });
  const tiers = priorityTiers([old, waiting, sorted], []);
  assert.deepEqual(ids(tiers.first), []);
  assert.deepEqual(ids(tiers.knowing), [waiting.id], 'nothing else on top: the unsorted one stands in');
  assert.deepEqual(ids(tiers.lower), [sorted.id, old.id]);
  assert.deepEqual(ids(tiers.unsorted), []);
});

test('Mail: provisional and pending conversations wait under Not sorted yet; outside goes under Earlier; the person’s pin wins', async () => {
  const { groupMail } = await import('../src/places/mail/list.js');
  const state = { isServerMode: true, mail: { details: {}, inboxGrouping: 'priority' }, server: { mail: { sorting: { job: { state: 'working', sorted: 0, total: 3 } } } } };
  const conv = (id, mail, fields = {}) => ({ id, kind: 'mail', status: 'active', title: `Letter ${id}`, publishedAt: NOW - 3_600_000, body: 'Hello.', mail: { box: 'inbox', ...mail }, ...fields });
  const groups = groupMail(state, [
    conv('p', { sortState: 'provisional', group: 'good' }),
    conv('w', { sortState: 'pending' }),
    conv('m', { sortState: 'model', group: 'good', lane: 'recent' }),
    conv('o', { sortState: 'outside', group: 'good' }, { publishedAt: NOW - 20 * 86_400_000 }),
    conv('x', { sortState: 'private', group: 'good' }, { private: { by: 'account' } }),
    conv('pin', { sortState: 'pending' }, { pinned: true }),
  ], NOW);
  const where = Object.fromEntries(groups.flatMap(({ id, items }) => items.map((item) => [item.id, id])));
  assert.equal(where.p, 'new');
  assert.equal(where.w, 'new');
  assert.equal(where.m, 'recent');
  assert.equal(where.o, 'earlier');
  assert.notEqual(where.x, 'new');
  assert.equal(where.pin, 'recent');
});

test('Mail elevates explicit delivery and payment actions, without calling routine updates replies', async () => {
  const { groupMail } = await import('../src/places/mail/list.js');
  const state = { isServerMode: true, mail: { details: {}, inboxGrouping: 'priority' } };
  const parcel = (id, body, mail = {}) => ({
    id, kind: 'mail', status: 'active', author: 'no-reply@example.org', title: id, body, publishedAt: NOW,
    mail: { group: 'rest', lane: 'held', category: 'delivery', sortState: 'model', ...mail },
  });
  const groups = groupMail(state, [
    parcel('Missed', 'The parcel did not fit in the box. Please pick a new delivery date in three days or it goes back.'),
    parcel('Collect', 'Your parcel is ready for collection.'),
    parcel('Shipped', 'Your parcel has shipped and can be tracked.'),
    parcel('Paid', 'Paid in full. Your next payment is due on Friday.'),
    parcel('Unpaid', 'Payment is due by Friday.', { category: 'receipt' }),
    parcel('Answered', 'Please pick a new delivery date.', { isAnswered: true }),
    parcel('Quoted', 'We delivered your parcel.\n> Please pick a new delivery date.'),
  ], NOW);
  assert.equal(groups[0].title, 'Needs attention');
  assert.deepEqual(ids(groups[0].items), ['Missed', 'Collect', 'Unpaid']);
});

test('evidence fills the top at each amount before a general high verdict; a match below the line is not evidence', () => {
  const item = (score, count) => Array.from({ length: count }, () => story({
    sortState: 'model', priorityEvidence: { kind: 'goal', score, why: 'Launch now has a new date.' },
  }));
  const higher = item(65, 12);
  const moderate = item(47, 16);
  const weak = item(25, 10);
  const general = story({ priority: 'lifted' });
  const hidden = story({ lowered: true, priorityEvidence: higher[0].priorityEvidence });
  const unsorted = story({ sortState: 'pending', priorityEvidence: higher[0].priorityEvidence });
  const source = [...higher, ...moderate, ...weak, general, hidden, unsorted];
  for (const [amount, expected] of [['calm', 7], ['balanced', 12], ['more', 18]]) {
    const view = priorityTiers(source, [], { amount });
    assert.equal(view.first.length + view.knowing.length, expected);
    assert.ok(view.more.includes(general));
    assert.ok(view.lower.includes(hidden));
    assert.ok(weak.every((one) => !view.first.some(({ item }) => item === one) && !view.knowing.includes(one)));
    assert.deepEqual(view.unsorted, [unsorted]);
  }
});

test('a prolific favourite source cannot crowd out specific matches', () => {
  const favourite = (source) => story({ sourceLabel: source, priorityEvidence: { kind: 'favourite', score: 62 } });
  const sources = Array.from({ length: 8 }, () => favourite('Workshop Journal')).concat(favourite('Night Sky'));
  const match = story({ sourceLabel: 'Flight Log', priorityEvidence: { kind: 'goal', score: 58 } });
  const papers = Array.from({ length: 20 }, (_, n) => story({ sourceLabel: `Paper ${n}`, score: 50, why: 'A concrete new development.' }));
  for (const [amount, cap] of [['calm', 2], ['balanced', 4], ['more', 5]]) {
    const { first, knowing } = priorityTiers([...sources, match, ...papers], [], { amount });
    const raised = [...first.map(({ item }) => item), ...knowing];
    assert.ok(first.some(({ item }) => item === match), `${amount}: the match leads`);
    assert.equal(new Set(first.map(({ item }) => item.sourceLabel)).size, first.length, `${amount}: one lead per source`);
    assert.ok(raised.filter((item) => item.sourceLabel === 'Workshop Journal').length <= cap, `${amount}: the favourite keeps to its share`);
  }
});
