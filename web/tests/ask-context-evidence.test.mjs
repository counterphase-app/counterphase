import assert from 'node:assert/strict';
import test from 'node:test';
import { contextEvidence } from '../src/panel/related.js';

test('Context gives reasons for shared items and only a count for related private notes', () => {
  const item = { id: 'open', kind: 'reading', title: 'Northbank barrier trial', subjects: ['Flood defence'] };
  const article = { id: 'related', kind: 'reading', title: 'Changes upstream', subjects: ['Flood defence'] };
  const note = { id: 'private', kind: 'note', title: 'Northbank barrier private plan', body: 'Private content', private: { by: 'item' } };
  const local = { id: 'local', kind: 'mail', title: 'Northbank barrier meeting', localLabel: { localOnly: true } };
  const result = contextEvidence([item, article, note, local], item);
  assert.deepEqual(result, { related: [{ item: article, reason: 'Shared topic · Flood defence' }], privateNotes: 1 });
  assert.doesNotMatch(JSON.stringify(result), /Private content|private plan|meeting/);
});
