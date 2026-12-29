import test from 'node:test';
import assert from 'node:assert/strict';
import { renderItemRow } from '../src/shared/row.js';

const state = { section: 'feed', statusFilter: 'saved', isServerMode: true, isReadOnly: true, podcast: {}, items: [] };
const episode = { id: 'a', title: 'Low tide', sourceLabel: 'Field Notes', kind: 'podcast', saved: true, status: 'active', durationSec: 1800, positionSec: 600, timestampLabel: 'Today' };

test('Saved rows show remaining time for listening, watching and reading', () => {
  for (const kind of ['podcast', 'video']) {
    const row = renderItemRow(state, { ...episode, kind });
    assert.match(row, /20 min left/);
    assert.match(row, /class="item-progress"[^>]+value="600"/);
  }
  assert.match(renderItemRow(state, { ...episode, kind: 'reading', readPlace: { block: 3, progress: 0.4 }, readMinutes: 10 }), /6 min left/);
});

test('Saved distinguishes unstarted, playing and finished media', () => {
  assert.match(renderItemRow(state, { ...episode, positionSec: 0 }), />30 min<\/span>/);
  assert.match(renderItemRow({ ...state, podcast: { playingId: 'a' } }, episode), /Playing/);
  assert.match(renderItemRow(state, { ...episode, positionSec: 1800 }), />Played<\/span>/);
  assert.match(renderItemRow(state, { ...episode, kind: 'video', positionSec: 1801 }), />Watched<\/span>/);
});
