/**
 * Run 2 · Catch-up Brief payload integration: attaching the "Worth catching up"
 * group to the Brief payload. Synthetic data only (invented names, example.com).
 * No network, no model calls, no browser.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CATCH_UP_BRIEF_LIMIT,
  CATCH_UP_BRIEF_TITLE,
  attachCatchUpGroup,
  catchUpItemKeys,
} from '../server/modules/brief/catch-up.mjs';
import { listCatchUpNominations } from '../server/modules/catch-up/nominations.mjs';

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

const payload = (groups = [], extra = {}) => ({ groups, ...extra });

const attach = (brief, input) => attachCatchUpGroup(brief, {
  nominations: [],
  briefItems: [],
  dismissedItemIds: new Set(),
  handledItemIds: new Set(),
  ...input,
});

const groupIds = (brief) => brief.groups.map((group) => group.id);
const catchUpGroupOf = (brief) => brief.groups.find((group) => group.id === 'catch-up');

test('CATCH_UP_BRIEF_TITLE is the spec wording owned by Comms', () => {
  assert.equal(CATCH_UP_BRIEF_TITLE, 'Worth catching up');
});

test('a Brief with no catch-up candidates has no catch-up group', () => {
  const ordinary = { id: 'picks', title: 'From your feed', items: [{ id: 'a' }] };
  const result = attach(payload([ordinary]), { nominations: [] });
  assert.deepEqual(groupIds(result), ['picks']);
  assert.equal(catchUpGroupOf(result), undefined);
});

test('three valid candidates produce exactly one group with id "catch-up"', () => {
  const result = attach(payload([]), {
    nominations: [nomination('n1'), nomination('n2'), nomination('n3')],
  });
  assert.deepEqual(groupIds(result), ['catch-up']);
  const group = catchUpGroupOf(result);
  assert.equal(group.title, CATCH_UP_BRIEF_TITLE);
  assert.deepEqual(group.items.map((item) => item.id), ['n1', 'n2', 'n3']);
});

test('the group title appears only when the group exists', () => {
  const empty = attach(payload([]), { nominations: [] });
  assert.equal(JSON.stringify(empty.groups).includes(CATCH_UP_BRIEF_TITLE), false);

  const shown = attach(payload([]), { nominations: [nomination('n1')] });
  assert.equal(catchUpGroupOf(shown).title, CATCH_UP_BRIEF_TITLE);
});

test('candidates overlapping an ordinary Brief item by any stable identifier are excluded', () => {
  const result = attach(payload([
    { id: 'ref-id', title: 'Ordinary', items: [] },
  ]), {
    nominations: [
      nomination('by-id'),
      nomination('by-thread', { threadKey: 'shared-thread' }),
      nomination('by-story', { storyKey: 'shared-story' }),
      nomination('by-external', { externalId: 'shared-ext' }),
      nomination('by-cross'),
      nomination('survivor'),
    ],
    briefItems: [
      { id: 'by-id', kind: 'mail' },
      { id: 'ref-thread', kind: 'mail', threadKey: 'shared-thread' },
      { id: 'ref-story', kind: 'mail', storyKey: 'shared-story' },
      { id: 'ref-ext', kind: 'mail', externalId: 'shared-ext' },
      { id: 'ref-cross', kind: 'mail', externalId: 'by-cross' },
    ],
  });
  assert.deepEqual(catchUpGroupOf(result).items.map((item) => item.id), ['survivor']);
});

test('private and No AI candidates are absent from the group', () => {
  const result = attach(payload([]), {
    nominations: [
      nomination('private', { flags: { private: true, noAI: false } }),
      nomination('noai', { flags: { private: false, noAI: true } }),
      nomination('ok'),
    ],
  });
  assert.deepEqual(catchUpGroupOf(result).items.map((item) => item.id), ['ok']);
});

test('missing, unknown, and non-boolean flags are treated as invalid and absent', () => {
  const result = attach(payload([]), {
    nominations: [
      nomination('missing', { flags: undefined }),
      nomination('unknown-key', { flags: { private: false, noAI: false, extra: true } }),
      nomination('missing-key', { flags: { private: false } }),
      nomination('string-private', { flags: { private: 'no', noAI: false } }),
      nomination('number-noai', { flags: { private: false, noAI: 1 } }),
      nomination('ok'),
    ],
  });
  assert.deepEqual(catchUpGroupOf(result).items.map((item) => item.id), ['ok']);
});

test('dismissed and handled candidates are absent from the group', () => {
  const result = attach(payload([]), {
    nominations: [nomination('dismissed'), nomination('handled'), nomination('ok')],
    dismissedItemIds: new Set(['dismissed']),
    handledItemIds: new Set(['handled']),
  });
  assert.deepEqual(catchUpGroupOf(result).items.map((item) => item.id), ['ok']);
});

test('existing non-catch-up groups keep their order and item object references', () => {
  const firstItems = [{ id: 'a' }];
  const secondItems = [{ id: 'b' }, { id: 'c' }];
  const first = { id: 'first', title: 'First', items: firstItems };
  const second = { id: 'second', title: 'Second', items: secondItems };
  const brief = payload([first, second], { extra: 'kept' });

  const result = attach(brief, { nominations: [nomination('n1')] });

  assert.notEqual(result, brief, 'returns a new brief object');
  assert.notEqual(result.groups, brief.groups, 'returns a new groups array');
  assert.equal(result.groups[0], first, 'first group is reused by reference');
  assert.equal(result.groups[1], second, 'second group is reused by reference');
  assert.equal(result.groups[0].items, firstItems, 'first group items are not copied');
  assert.equal(result.groups[1].items, secondItems, 'second group items are not copied');
  assert.equal(result.extra, 'kept', 'other brief fields are kept');
  assert.deepEqual(brief.groups, [first, second], 'input brief is not mutated');
});

test('an existing catch-up group is replaced with exactly one group of selected items', () => {
  const first = { id: 'first', title: 'First', items: [{ id: 'a' }] };
  const oldCatchUp = { id: 'catch-up', title: 'Old', items: [{ id: 'stale' }] };
  const second = { id: 'second', title: 'Second', items: [{ id: 'b' }] };
  const brief = payload([first, oldCatchUp, second]);

  const result = attach(brief, { nominations: [nomination('n1'), nomination('n2')] });

  assert.deepEqual(groupIds(result), ['first', 'second', 'catch-up']);
  assert.equal(result.groups.filter((group) => group.id === 'catch-up').length, 1);
  assert.equal(result.groups[0], first);
  assert.equal(result.groups[1], second);
  const replacement = catchUpGroupOf(result);
  assert.notEqual(replacement, oldCatchUp);
  assert.deepEqual(replacement.items.map((item) => item.id), ['n1', 'n2']);
});

test('an existing catch-up group is dropped when no selected items remain', () => {
  const first = { id: 'first', title: 'First', items: [{ id: 'a' }] };
  const oldCatchUp = { id: 'catch-up', title: 'Old', items: [{ id: 'stale' }] };
  const result = attach(payload([first, oldCatchUp]), { nominations: [] });
  assert.deepEqual(groupIds(result), ['first']);
  assert.equal(result.groups[0], first);
});

test('more than three server-ranked valid candidates are capped at three', () => {
  const five = Array.from({ length: 5 }, (_, i) => nomination(`n${i + 1}`));
  const result = attach(payload([]), { nominations: five });
  const group = catchUpGroupOf(result);
  assert.equal(group.items.length, CATCH_UP_BRIEF_LIMIT);
  assert.deepEqual(group.items.map((item) => item.id), ['n1', 'n2', 'n3']);
});

test('attachCatchUpGroup tolerates a missing or empty brief', () => {
  assert.deepEqual(attachCatchUpGroup(undefined, { nominations: [nomination('n1')] }).groups.map((g) => g.id), ['catch-up']);
  assert.deepEqual(attachCatchUpGroup(null, { nominations: [] }).groups, []);
  assert.deepEqual(attachCatchUpGroup(payload([]), { nominations: [] }).groups, []);
});

test('listCatchUpNominations returns an empty list when no source exists', () => {
  assert.deepEqual(listCatchUpNominations(), []);
  assert.deepEqual(listCatchUpNominations({}), []);
  assert.deepEqual(listCatchUpNominations({ store: { readRecords: () => { throw new Error('no table'); } } }), []);
});

test('listCatchUpNominations projects injected nominations and drops non-records', () => {
  const source = [nomination('n1'), null, 'not-an-object', nomination('n2', { kind: 'feed' })];
  const ctx = { getCatchUpNominations: () => source };
  assert.deepEqual(listCatchUpNominations(ctx).map((item) => item.id), ['n1', 'n2']);
});

test('listCatchUpNominations reads persisted table records when the table exists', () => {
  const store = { readRecords: (name) => (name === 'catch_up_nominations' ? { n1: nomination('n1'), n2: nomination('n2') } : {}) };
  assert.deepEqual(listCatchUpNominations({ store }).map((item) => item.id), ['n1', 'n2']);
});

test('catchUpItemKeys remains available for stable identifier comparison', () => {
  assert.deepEqual(
    [...catchUpItemKeys({ id: 'a', kind: 'feed', externalId: 'b', threadKey: 'c', storyKey: 'd' })].sort(),
    ['feed:a', 'feed:b', 'feed:c', 'feed:d'],
  );
});
