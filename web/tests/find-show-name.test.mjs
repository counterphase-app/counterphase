// Test 6 walkthrough: Find named The Rest Is History "Goalhanger", the company in the feed's author field, while the
// Feed, the reader and the Brief use the show's name (Marc's item 17).
import assert from 'node:assert/strict';
import test from 'node:test';
import { describe } from '../src/frame/find/views.js';

test('a podcast in Find goes by its show', () => {
  const line = describe({ kind: 'podcast', author: 'Goalhanger', source: 'The Rest Is History', at: Date.UTC(2026, 11, 17) });
  assert.match(line, /^The Rest Is History · Podcast/);
  assert.doesNotMatch(line, /Goalhanger/);
});

test('an article still goes by its writer', () => {
  assert.match(describe({ kind: 'reading', author: 'Ben Thompson', source: 'Stratechery', at: Date.UTC(2026, 11, 16) }), /^Ben Thompson · /);
});
