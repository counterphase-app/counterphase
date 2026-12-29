/**
 * Run 1 · Catch-up item selection contract: pure sanitising, deduplication, and
 * capping of already-computed server catch-up nominations for the Brief.
 * Synthetic data only (invented names, example.com). No network, no git, no browser.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CATCH_UP_BRIEF_LIMIT,
  catchUpItemKeys,
  normaliseCatchUpNomination,
  selectCatchUpBriefItems,
} from '../server/modules/brief/catch-up.mjs';

const nomination = (id, overrides = {}) => ({
  id,
  kind: 'mail',
  externalId: `ext-${id}`,
  originalDate: '2026-12-10T09:00:00Z',
  reason: 'Worth another look',
  action: 'open',
  title: `Synthetic message ${id}`,
  href: `https://example.com/${id}`,
  flags: { private: false, noAI: false },
  ...overrides,
});

const selection = (overrides = {}) => ({
  nominations: [],
  briefItems: [],
  dismissedItemIds: new Set(),
  handledItemIds: new Set(),
  ...overrides,
});

const ids = (items) => items.map((item) => item.id);

test('CATCH_UP_BRIEF_LIMIT is three', () => {
  assert.equal(CATCH_UP_BRIEF_LIMIT, 3);
});

test('normaliseCatchUpNomination returns a sanitised display item', () => {
  const item = normaliseCatchUpNomination(nomination('n1', { threadKey: 'thread-1', storyKey: 'story-1' }));
  assert.deepEqual(item, {
    id: 'n1',
    kind: 'mail',
    externalId: 'ext-n1',
    originalDate: '2026-12-10T09:00:00Z',
    reason: 'Worth another look',
    action: 'open',
    title: 'Synthetic message n1',
    href: 'https://example.com/n1',
  });
  assert.ok(!('flags' in item), 'flags is stripped');
  assert.ok(!('threadKey' in item), 'threadKey is stripped');
  assert.ok(!('storyKey' in item), 'storyKey is stripped');
});

test('normaliseCatchUpNomination rejects invalid nominations', () => {
  assert.equal(normaliseCatchUpNomination(null), null);
  assert.equal(normaliseCatchUpNomination('nope'), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), id: undefined }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), kind: 'event' }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), action: 'archive' }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), flags: undefined }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), flags: [] }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), flags: { private: false, noAI: false, extra: true } }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), flags: { private: false } }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), flags: { private: 'no', noAI: false } }), null);
  assert.equal(normaliseCatchUpNomination({ ...nomination('n1'), flags: { private: false, noAI: 1 } }), null);
});

test('catchUpItemKeys collects all non-empty identifiers prefixed by kind', () => {
  assert.ok(catchUpItemKeys(nomination('n1', { threadKey: 'thread-1', storyKey: 'story-1' })) instanceof Set);
  assert.deepEqual(
    [...catchUpItemKeys({ id: 'a', kind: 'feed', externalId: 'b', threadKey: 'c', storyKey: 'd' })].sort(),
    ['feed:a', 'feed:b', 'feed:c', 'feed:d'],
  );
  assert.deepEqual([...catchUpItemKeys({ id: '', kind: 'mail', externalId: '', threadKey: '', storyKey: '' })], []);
  assert.deepEqual([...catchUpItemKeys(null)], []);
});

test('private and No AI nominations are excluded', () => {
  const result = selectCatchUpBriefItems(selection({
    nominations: [
      nomination('private-1', { flags: { private: true, noAI: false } }),
      nomination('noai-1', { flags: { private: false, noAI: true } }),
      nomination('ok-1'),
    ],
  }));
  assert.deepEqual(ids(result), ['ok-1']);
});

test('missing flags, unknown flag keys, and non-boolean flag values are excluded fail-closed', () => {
  const result = selectCatchUpBriefItems(selection({
    nominations: [
      nomination('missing', { flags: undefined }),
      nomination('extra-key', { flags: { private: false, noAI: false, unknown: true } }),
      nomination('string-private', { flags: { private: 'no', noAI: false } }),
      nomination('ok-1'),
    ],
  }));
  assert.deepEqual(ids(result), ['ok-1']);
});

test('dismissed and handled nominations are excluded by id', () => {
  const result = selectCatchUpBriefItems(selection({
    nominations: [nomination('d1'), nomination('h1'), nomination('ok-1')],
    dismissedItemIds: new Set(['d1']),
    handledItemIds: new Set(['h1']),
  }));
  assert.deepEqual(ids(result), ['ok-1']);
});

test('duplicate detection compares all identifiers against the ordinary Brief', () => {
  const result = selectCatchUpBriefItems(selection({
    nominations: [
      nomination('by-thread', { threadKey: 'shared-thread' }),
      nomination('by-story', { storyKey: 'shared-story' }),
      nomination('by-external', { externalId: 'shared-ext' }),
      nomination('by-id'),
      nomination('by-cross'),
      nomination('survivor'),
    ],
    briefItems: [
      { id: 'ref-thread', kind: 'mail', threadKey: 'shared-thread' },
      { id: 'ref-story', kind: 'mail', storyKey: 'shared-story' },
      { id: 'ref-ext', kind: 'mail', externalId: 'shared-ext' },
      { id: 'by-id', kind: 'mail' },
      { id: 'ref-cross', kind: 'mail', externalId: 'by-cross' },
    ],
  }));
  assert.deepEqual(ids(result), ['survivor']);
});

test('duplicate detection within catch-up keeps the first server-ranked occurrence', () => {
  const result = selectCatchUpBriefItems(selection({
    nominations: [
      nomination('first', { threadKey: 'shared-inner' }),
      nomination('second', { threadKey: 'shared-inner' }),
      nomination('third'),
    ],
  }));
  assert.deepEqual(ids(result), ['first', 'third']);
});

test('six valid non-duplicate nominations return exactly three in server order', () => {
  const six = Array.from({ length: 6 }, (_, i) => nomination(`n${i + 1}`));
  const result = selectCatchUpBriefItems(selection({ nominations: six }));
  assert.deepEqual(ids(result), ['n1', 'n2', 'n3']);
  assert.equal(result.length, CATCH_UP_BRIEF_LIMIT);
});

test('invalid action values are dropped', () => {
  const result = selectCatchUpBriefItems(selection({
    nominations: [nomination('bad', { action: 'archive' }), nomination('ok-1')],
  }));
  assert.deepEqual(ids(result), ['ok-1']);
});

test('empty input returns an empty list', () => {
  assert.deepEqual(selectCatchUpBriefItems(selection()), []);
  assert.deepEqual(selectCatchUpBriefItems(), []);
  assert.deepEqual(selectCatchUpBriefItems(selection({
    nominations: [],
    briefItems: [],
    dismissedItemIds: new Set(),
    handledItemIds: new Set(),
  })), []);
});

test('output objects contain only the display-item fields', () => {
  const [item] = selectCatchUpBriefItems(selection({
    nominations: [nomination('n1', { threadKey: 't', storyKey: 's' })],
  }));
  assert.deepEqual(Object.keys(item).sort(), [
    'action',
    'externalId',
    'href',
    'id',
    'kind',
    'originalDate',
    'reason',
    'title',
  ]);
  assert.ok(!('flags' in item), 'flags is stripped');
  assert.ok(!('threadKey' in item), 'threadKey is stripped');
  assert.ok(!('storyKey' in item), 'storyKey is stripped');
});

test('now is accepted but not used for filtering', () => {
  const result = selectCatchUpBriefItems(selection({
    nominations: [nomination('n1')],
    now: '2020-01-01T00:00:00Z',
  }));
  assert.deepEqual(ids(result), ['n1']);
});

test('selection does not mutate input arrays or sets', () => {
  const nominations = [nomination('d1'), nomination('keep')];
  const briefItems = [{ id: 'ref-1', kind: 'mail' }];
  const dismissed = new Set(['d1']);
  const handled = new Set(['h1']);
  const beforeNominations = JSON.stringify(nominations);
  const beforeBriefItems = JSON.stringify(briefItems);
  const beforeDismissed = [...dismissed];
  const beforeHandled = [...handled];

  const result = selectCatchUpBriefItems({ nominations, briefItems, dismissedItemIds: dismissed, handledItemIds: handled });

  assert.deepEqual(ids(result), ['keep']);
  assert.equal(JSON.stringify(nominations), beforeNominations);
  assert.equal(JSON.stringify(briefItems), beforeBriefItems);
  assert.deepEqual([...dismissed], beforeDismissed);
  assert.deepEqual([...handled], beforeHandled);
});
