// Test 6 walkthrough fault: on the wide Feed the reader shows the selected item before it is opened. Summarise and
// the Context button then did nothing ("Context: open an item first"), while the item was plainly on screen.
// Now both open the shown item, as a click on it would, and then the Context panel.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openItem, readerItem } from '../src/places/ask/screen.js';
import { panelActions } from '../src/panel/actions.js';
import { requestSummary } from '../src/reader/summaryControl.js';

const ITEM = { id: 'feed-1', kind: 'reading', title: 'A long article', excerpt: 'Enough words to summarise. '.repeat(20), status: 'active' };

function fakeStore() {
  const state = { section: 'feed', isServerMode: true, isReadOnly: false, server: { ai: {} }, items: [ITEM], selectedId: ITEM.id, selectedItem: ITEM, openedId: null };
  const calls = [];
  return {
    calls, state,
    getState: () => state,
    selectItem(id) { calls.push(['selectItem', id]); state.openedId = id; },
    showSummary(id) { calls.push(['showSummary', id]); },
    openPanel(tab, options) { calls.push(['openPanel', tab, options?.requestSummary || null]); },
  };
}

test('the item shown beside the Feed counts as in the reader, though not yet opened', () => {
  const { state } = fakeStore();
  assert.equal(openItem(state), null);
  assert.equal(readerItem(state), ITEM);
  assert.equal(readerItem({ ...state, section: 'today' }), null, 'the Brief has no reader beside it');
});

test('Summarise opens the previewed item and asks for its summary on the card', () => {
  const store = fakeStore();
  requestSummary(store);
  assert.deepEqual(store.calls, [['selectItem', ITEM.id], ['showSummary', ITEM.id]]);
});

test('the Context button opens the previewed item before the panel', () => {
  const store = fakeStore();
  panelActions['open-panel']({ store, el: { dataset: { tab: 'summary' } } });
  assert.deepEqual(store.calls.map(([name, tab]) => [name, tab ?? null].filter(Boolean)), [['selectItem', ITEM.id], ['openPanel', 'summary']]);
});

test('Glance does not open anything', () => {
  const store = fakeStore();
  panelActions['open-panel']({ store, el: { dataset: { tab: 'glance' } } });
  assert.deepEqual(store.calls.map(([name]) => name), ['openPanel']);
});
