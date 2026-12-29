/** Places that do not shift: the order is always right, and as few items as possible get a new number. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepPlaces } from '../server/modules/phone/order.mjs';

const changed = (before, after) => [...after].filter(([id, place]) => before.get(id) !== place).map(([id]) => id);
const isRight = (ids, places) => assert.deepEqual([...places].sort(([, a], [, b]) => a - b).map(([id]) => id), ids);

test('only what is new or moved gets another place', () => {
  const ids = Array.from({ length: 50 }, (_, index) => `i${index}`);
  const before = keepPlaces(ids, new Map());
  isRight(ids, before);
  for (const [next, moved] of /** @type {[string[], string[]][]} */ ([
    [ids, []],
    [['new', ...ids], ['new']],
    [[...ids, 'a', 'b'], ['a', 'b']],
    [[...ids.slice(0, 20), 'a', 'b', ...ids.slice(20)], ['a', 'b']],
    [ids.filter((_, index) => index % 3), []],
    [['i40', ...ids.filter((id) => id !== 'i40')], ['i40']],
  ])) {
    const after = keepPlaces(next, before);
    isRight(next, after);
    assert.deepEqual(changed(before, after), moved);
  }
});

test('the order stays right after many changes at the same spot, also when there is no room left', () => {
  let ids = ['first', 'last'];
  let places = keepPlaces(ids, new Map());
  for (let index = 0; index < 100; index += 1) {
    ids = ['first', `n${index}`, ...ids.slice(1)];
    places = keepPlaces(ids, places);
    isRight(ids, places);
    assert.ok([...places.values()].every(Number.isSafeInteger));
  }
  assert.deepEqual(keepPlaces([], places), new Map());
});
