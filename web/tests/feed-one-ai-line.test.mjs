import test from 'node:test';
import assert from 'node:assert/strict';
import { rowReason } from '../src/places/feed/design-row.js';

// Marc, Test 7: Feed cards showed two AI lines saying the same thing.

test('a reason that restates the summary gives way to the summary', () => {
  const summary = 'The footbridge reopens on Saturday with a higher railing.';
  assert.equal(rowReason({}, 'The footbridge reopens on Saturday.', summary), '');
  assert.equal(rowReason({ priorityEvidence: { kind: 'interest' } }, 'The footbridge reopens on Saturday.', summary), '');
});

test('"Why this" only when the reason is about the person', () => {
  const summary = 'The harbour clock was repaired this morning.';
  assert.match(rowReason({}, 'The clock you follow changed this week.', summary), /Why this/);
  assert.match(rowReason({ priorityEvidence: { kind: 'source' } }, 'From Harbour Journal, a source you read.', summary), /Why this/);
  assert.match(rowReason({ priorityEvidence: { kind: 'interest' } }, 'Matches clocks and repair.', summary), /Why this/);
  // A general reason with a summary: the summary alone.
  assert.equal(rowReason({}, 'An important local story.', summary), '');
  // A general reason without a summary: the AI line, without "Why this".
  const plain = rowReason({}, 'An important local story.', '');
  assert.match(plain, /An important local story\./);
  assert.doesNotMatch(plain, /Why this/);
  assert.equal(rowReason({}, '', summary), '');
});
