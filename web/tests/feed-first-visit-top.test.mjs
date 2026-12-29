// Test 6 walkthrough fault: on the first visit after the start, the Feed opened in the middle of its list with Lower
// priority unfolded. The item picked before sorting finished (the newest) stayed selected after sorting put it under
// Lower priority, and a selected item opens its group. A selection the person did not make now starts at the top.
import assert from 'node:assert/strict';
import test from 'node:test';
import { priorityPlaces } from '../src/places/feed/priority-tiers.js';

const NOW = Date.UTC(2026, 11, 21, 15);
let seq = 0;
const story = (fields = {}) => ({
  id: `p${++seq}`, kind: 'reading', status: 'active', title: `Report ${seq}`, sourceLabel: `Source ${seq}`,
  publishedAt: NOW - seq * 3_600_000, sortState: 'model', sortedByAgentAt: NOW, ...fields,
});

test('the top of the Priority Feed is its first lead, and weak items are folded away', () => {
  const newestWeak = story({ score: 9, publishedAt: NOW - 60_000 });
  const strong = story({ score: 74, why: 'New episode on the fall of Constantinople.' });
  const good = Array.from({ length: 6 }, (_, n) => story({ sourceLabel: `Paper ${n}`, score: 45 + n, why: 'A concrete development.' }));
  const weak = Array.from({ length: 30 }, () => story({ score: 10 }));
  const places = priorityPlaces([newestWeak, ...weak, ...good, strong], { amount: 'balanced' });
  assert.equal(places.top.id, strong.id);
  assert.equal(places.folded.has(newestWeak.id), true, 'the newest item, picked before sorting, is under Lower priority');
  assert.equal(places.folded.has(strong.id), false);
  // J and K walked the list newest first, so the next item was somewhere under Lower priority.
  assert.equal(places.order[0].id, strong.id, 'the next and previous item follow the page');
  assert.equal(places.order.length, 38);
  assert.ok(places.order.indexOf(newestWeak) > places.order.indexOf(good.at(-1)), 'weak items come after the good ones');
});

test('while nothing is sorted the newest stands at the top', () => {
  const waiting = [story({ sortState: 'provisional', sortedByAgentAt: undefined, publishedAt: NOW - 1000 }), story({ sortState: 'provisional', sortedByAgentAt: undefined })];
  const places = priorityPlaces(waiting, { amount: 'balanced' });
  assert.equal(places.top.id, waiting[0].id);
  assert.equal(places.folded.size, 0);
});
