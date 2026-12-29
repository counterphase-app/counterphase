/**
 * "Read later" model and Saved grouping — pure, synchronous, synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isReadLaterMail, readLaterGroup, readLaterMail } from '../src/places/saved/readLater.js';
import { groupVisibleItems } from '../src/shared/lists.js';

const mail = (id, extra = {}) => ({
  id,
  kind: 'mail',
  title: `Mail ${id}`,
  status: 'active',
  saved: true,
  savedBucket: 'read-later',
  publishedAt: 1000,
  sortOrder: 0,
  ...extra,
});

test('isReadLaterMail is true only for saved, read-later, not-done mail', () => {
  assert.equal(isReadLaterMail(mail('m1')), true);
  assert.equal(isReadLaterMail(mail('m1', { kind: 'reading' })), false);
  assert.equal(isReadLaterMail(mail('m1', { savedBucket: 'top-picks' })), false);
  assert.equal(isReadLaterMail(mail('m1', { saved: false, savedBucket: 'read-later' })), false);
  assert.equal(isReadLaterMail(mail('m1', { status: 'done' })), false);
  assert.equal(isReadLaterMail(null), false);
  assert.equal(isReadLaterMail(undefined), false);
});

test('readLaterMail sorts newest first and drops everything that is not read-later', () => {
  const items = [
    mail('old', { publishedAt: 100 }),
    mail('done', { status: 'done' }),
    mail('notsaved', { saved: false }),
    mail('other', { savedBucket: 'someday' }),
    mail('reading', { kind: 'reading' }),
    mail('mid', { publishedAt: 200, sortOrder: 9 }),
    mail('new', { publishedAt: 300 }),
  ];
  assert.deepEqual(readLaterMail(items).map((i) => i.id), ['new', 'mid', 'old']);
  assert.deepEqual(readLaterMail([mail('b', { publishedAt: 5, sortOrder: 9 }), mail('a', { publishedAt: 5, sortOrder: 1 })]).map((i) => i.id), ['a', 'b']);
  assert.deepEqual(readLaterMail([mail('z', { publishedAt: 5 }), mail('a', { publishedAt: 5 })]).map((i) => i.id), ['a', 'z']);
  assert.deepEqual(readLaterMail(null), []);
  assert.deepEqual(readLaterMail('nope'), []);
});

test('readLaterGroup returns the group or null when empty', () => {
  assert.equal(readLaterGroup([]), null);
  assert.equal(readLaterGroup([mail('r', { kind: 'reading' })]), null);
  assert.deepEqual(readLaterGroup([mail('m1'), mail('r', { kind: 'reading' })]), { id: 'read-later', title: 'Read later', tone: 'mail', items: [mail('m1')] });
});

test('groupVisibleItems saved leads with Read later and never double-lists its mail', () => {
  const fixture = [
    { id: 'tp-1', kind: 'reading', status: 'active', saved: true, savedBucket: 'top-picks', publishedAt: 200, sortOrder: 1 },
    mail('rl-new', { publishedAt: 300 }),
    { id: 'cu-1', kind: 'video', status: 'active', saved: true, savedBucket: 'coming-up', publishedAt: 150, sortOrder: 1 },
    mail('rl-old', { publishedAt: 100 }),
    { id: 'sd-1', kind: 'podcast', status: 'active', saved: true, savedBucket: 'someday', publishedAt: 120, sortOrder: 1 },
    mail('rl-done', { status: 'done' }),
  ];
  const groups = groupVisibleItems('saved', 'all', fixture);
  assert.deepEqual(groups.map((g) => g.id), ['read-later', 'top-picks', 'coming-up', 'someday']);
  assert.deepEqual(groups[0].items.map((i) => i.id), ['rl-new', 'rl-old']);
  assert.deepEqual(groups.find((g) => g.id === 'top-picks').items.map((i) => i.id), ['tp-1']);
  assert.equal(groups.filter((g) => g.id !== 'read-later').some((g) => g.items.some((i) => i.id.startsWith('rl-'))), false);
  const without = groupVisibleItems('saved', 'all', [fixture[0]]);
  assert.equal(without.some((g) => g.id === 'read-later'), false);
});

test('the model runs without fetch', () => {
  const before = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('no fetch'); };
  try {
    assert.equal(isReadLaterMail(mail('m1')), true);
    assert.equal(readLaterGroup([mail('m1')]).title, 'Read later');
  } finally {
    if (before === undefined) delete globalThis.fetch;
    else globalThis.fetch = before;
  }
});
