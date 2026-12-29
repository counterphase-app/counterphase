// Test 6 walkthrough fault: switching the Feed between Cards and List kept the same pixel offset, so the person
// landed among other items. Both views draw new rows for the same items, so the row at the top is found again by its item.
import assert from 'node:assert/strict';
import test from 'node:test';
import { holdList } from '../src/frame/places.js';

globalThis.CSS ??= { escape: value => String(value).replace(/["\\]/g, '\\$&') };

/** A list column whose rows sit one below the other, `height` pixels each, scrolled by `scrollTop`. */
function fakeColumn(ids, height) {
  const column = {
    scrollTop: 0,
    rows: [],
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => column.rows,
    querySelector: (selector) => column.rows.find(row => selector.includes(`"${row.dataset.id}"`)) || null,
    draw(nextIds, nextHeight) {
      column.rows = nextIds.map((id, index) => ({
        dataset: { id },
        isConnected: true,
        getBoundingClientRect: () => ({ top: index * nextHeight - column.scrollTop, bottom: (index + 1) * nextHeight - column.scrollTop }),
      }));
    },
  };
  column.draw(ids, height);
  return column;
}

test('Cards to List keeps the item that was at the top of the list at the top', () => {
  const ids = Array.from({ length: 40 }, (_, index) => `feed-${index}`);
  const column = fakeColumn(ids, 300); // cards
  column.scrollTop = 3000; // feed-10 at the top
  const root = { querySelector: () => column };
  const release = holdList(root);
  const old = column.rows;
  column.draw(ids, 120); // list rows are shorter, and new elements
  old.forEach(row => { row.isConnected = false; });
  release();
  assert.equal(column.scrollTop, 1200, 'feed-10 is at the top again');
});
